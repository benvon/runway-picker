import { isDeepStrictEqual } from 'node:util';

// These devDependencies run the production build and Cloudflare deploy commands.
const PRODUCTION_TOOLS = ['vite', 'wrangler'];
const PACKAGE_IDENTITY = ['name', 'version', 'resolved', 'integrity'];

function lockPackages(lockfile) {
  if (lockfile === null) {
    return {};
  }
  if (!lockfile.packages?.['']) {
    throw new Error('Production release planning requires an npm lockfile with package entries.');
  }
  return lockfile.packages;
}

function productionRoots(packages) {
  const root = packages[''] ?? {};
  return new Set([
    ...Object.keys(root.dependencies ?? {}),
    ...Object.keys(root.optionalDependencies ?? {}),
    ...PRODUCTION_TOOLS.filter((name) => Object.hasOwn(root.devDependencies ?? {}, name))
  ]);
}

function parentPackage(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/node_modules/')));
}

function resolvePackage(packages, from, name) {
  let path = from;
  while (true) {
    const candidate = path ? `${path}/node_modules/${name}` : `node_modules/${name}`;
    if (Object.hasOwn(packages, candidate)) {
      return candidate;
    }
    if (!path) {
      return undefined;
    }
    path = parentPackage(path);
  }
}

function resolvedDependencies(packages, path) {
  const entry = packages[path];
  const dependencies = { ...entry.dependencies, ...entry.optionalDependencies };
  const peers = Object.keys(entry.peerDependencies ?? {}).filter((name) => {
    // Follow required peers and optional runtime integrations. Wrangler's
    // workers-utils exposes Vitest integration only for tests.
    const isWorkersTestPeer = name === 'vitest' && ('/' + path).endsWith('/node_modules/@cloudflare/workers-utils');
    const isDevelopmentPeer = name.startsWith('@types/') || isWorkersTestPeer;
    return !(isDevelopmentPeer && entry.peerDependenciesMeta?.[name]?.optional);
  });
  const resolved = new Map();

  for (const name of new Set([...Object.keys(dependencies), ...peers])) {
    // npm installs peers at or above the dependent package, not inside it.
    const from = Object.hasOwn(dependencies, name) ? path : parentPackage(path);
    const target = resolvePackage(packages, from, name);
    if (target) {
      resolved.set(name, target);
    }
  }
  return resolved;
}

export function productionDependenciesChanged(previousLock, nextLock) {
  const previous = lockPackages(previousLock);
  const next = lockPackages(nextLock);
  const roots = productionRoots(previous);
  if (!isDeepStrictEqual(roots, productionRoots(next))) {
    return true;
  }

  const pending = [...roots].map((name) => [
    resolvePackage(previous, '', name),
    resolvePackage(next, '', name)
  ]);
  const visited = new Set();

  // Compare matching dependency edges regardless of hoisting, and visit each
  // pair once so deduplicated dependencies and peer cycles terminate.
  while (pending.length > 0) {
    const [before, after] = pending.pop();
    const pair = JSON.stringify([before, after]);
    if (visited.has(pair)) {
      continue;
    }
    visited.add(pair);

    const beforePackage = previous[before];
    const afterPackage = next[after];
    if (!beforePackage || !afterPackage) {
      if (beforePackage !== afterPackage) {
        return true;
      }
      continue;
    }
    if (PACKAGE_IDENTITY.some((key) => beforePackage[key] !== afterPackage[key])) {
      return true;
    }

    const beforeEdges = resolvedDependencies(previous, before);
    const afterEdges = resolvedDependencies(next, after);
    if (beforeEdges.size !== afterEdges.size) {
      return true;
    }
    for (const [name, beforeTarget] of beforeEdges) {
      pending.push([beforeTarget, afterEdges.get(name)]);
    }
  }
  return false;
}
