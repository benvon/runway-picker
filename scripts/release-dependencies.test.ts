import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { productionDependenciesChanged } from './release-dependencies.mjs';

function fixture() {
  return {
    packages: {
      '': {
        dependencies: { 'app-runtime': '^1.0.0' },
        devDependencies: {
          '@types/node': '^22.0.0',
          eslint: '^10.0.0',
          jsdom: '^31.0.0',
          vite: '^8.0.0',
          wrangler: '^4.0.0'
        }
      },
      'node_modules/app-runtime': { version: '1.0.0', dependencies: { shared: '^1.0.0' } },
      'node_modules/@types/node': { version: '22.0.0' },
      'node_modules/eslint': { version: '10.0.0', dependencies: { shared: '^1.0.0' } },
      'node_modules/jsdom': { version: '31.0.0', dependencies: { transport: '^1.0.0' } },
      'node_modules/jsdom/node_modules/transport': { version: '1.0.0' },
      'node_modules/shared': { version: '1.0.0' },
      'node_modules/transport': { version: '2.0.0' },
      'node_modules/vite': {
        version: '8.0.0',
        optionalDependencies: { 'native-tool': '^1.0.0' },
        peerDependencies: { '@types/node': '^22.0.0', minifier: '^1.0.0' },
        peerDependenciesMeta: { '@types/node': { optional: true }, minifier: { optional: true } }
      },
      'node_modules/minifier': { version: '1.0.0' },
      'node_modules/native-tool': { version: '1.0.0' },
      'node_modules/wrangler': { version: '4.0.0', dependencies: { transport: '^2.0.0' } }
    }
  };
}

describe('production release dependencies', () => {
  it.each([
    ['node_modules/app-runtime', '1.1.0'],
    ['node_modules/vite', '8.1.0'],
    ['node_modules/wrangler', '4.1.0'],
    ['node_modules/transport', '2.1.0'],
    ['node_modules/shared', '1.1.0'],
    ['node_modules/native-tool', '1.1.0'],
    ['node_modules/minifier', '1.1.0']
  ] as const)('detects changes to %s', (path, version) => {
    const before = fixture();
    const after = fixture();
    after.packages[path].version = version;
    expect(productionDependenciesChanged(before, after)).toBe(true);
  });

  it('ignores tests, lint, optional type declarations, and a test-only copy of a production package', () => {
    const before = fixture();
    const after = fixture();
    after.packages['node_modules/@types/node'].version = '22.1.0';
    after.packages['node_modules/eslint'].version = '10.1.0';
    after.packages['node_modules/jsdom'].version = '31.1.0';
    after.packages['node_modules/jsdom/node_modules/transport'].version = '1.1.0';
    expect(productionDependenciesChanged(before, after)).toBe(false);
  });

  it('ignores the test integration exposed by Wrangler in the repository lockfile', () => {
    const lockfile = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

    for (const name of ['vitest', 'jsdom', '@vitest/coverage-v8']) {
      const updated = structuredClone(lockfile);
      updated.packages['node_modules/' + name].version += '-test-update';
      expect(productionDependenciesChanged(lockfile, updated), name).toBe(false);
    }
  });

  it('compares the nested dependency selected by the production tool', () => {
    const before = fixture();
    const path = 'node_modules/wrangler/node_modules/transport';
    const hoisted = before.packages['node_modules/transport'];
    const relocated = { packages: { ...before.packages, [path]: hoisted } };
    expect(productionDependenciesChanged(before, relocated)).toBe(false);

    const upgraded = { packages: { ...relocated.packages, [path]: { version: '2.1.0' } } };
    expect(productionDependenciesChanged(relocated, upgraded)).toBe(true);
  });

  it('detects new runtime roots and handles a first release without a baseline', () => {
    const before = fixture();
    const after = {
      packages: {
        ...before.packages,
        '': {
          ...before.packages[''],
          dependencies: { ...before.packages[''].dependencies, transport: '^2.0.0' }
        }
      }
    };
    expect(productionDependenciesChanged(before, after)).toBe(true);
    expect(productionDependenciesChanged(null, before)).toBe(true);
    expect(productionDependenciesChanged(null, null)).toBe(false);
  });

  it('handles peer cycles and notices a removed optional dependency', () => {
    const before = fixture();
    const { 'node_modules/native-tool': nativeTool, ...rest } = before.packages;
    const packages = { ...rest, 'node_modules/minifier': { version: '1.0.0', peerDependencies: { vite: '^8.0.0' } } };
    const after = { packages: { ...packages, 'node_modules/native-tool': nativeTool } };
    expect(productionDependenciesChanged(after, after)).toBe(false);
    expect(productionDependenciesChanged(after, { packages })).toBe(true);
  });
});
