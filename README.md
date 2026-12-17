# runway-picker

Runway Picker is a high-contrast, mobile-first web app for pilots to compare runway headwind and crosswind components from METAR wind data.

## Features

- ICAO-first input flow (primary airport + optional alternate for missing runway/weather data)
- Airport lookup via local API proxy (`/api/airport`) backed by the dedicated Cloudflare Worker
- Airport-location lookup via local API proxy (`/api/airport-location`) for alternate-METAR distance safety checks
- METAR lookup via local API proxy (`/api/metar`) backed by a dedicated Cloudflare Worker
- Shared adapter-driven caching (edge cache + KV + Durable Object single-flight)
- Structured cache provenance metadata returned from `/api/metar` and `/api/airport` (`cache` object + `X-Runway-Cache-Status`)
- Sustained and gust component calculations for each runway
- Closed runways are always excluded from best-runway recommendation logic
- Best-runway selection by:
  1. greatest headwind
  2. lowest crosswind tie-break
  3. longest runway tie-break
  4. smallest runway number tie-break
  5. alphanumeric runway ID tie-break

## Local development

```bash
npm install
npm run dev
```

## Quality checks

```bash
npm run typecheck
npm run lint
npm run test:coverage
npm run build
```

### Local CI parity

```bash
make ci
```

- `make ci` runs install, typecheck, lint, tests, build, secret scan, workflow lint, and dependency audit.
- If `PREVIEW_URL` is set, `make ci` also runs E2E checks.
- Run E2E manually any time with:

```bash
make ci-e2e
```

## Cloudflare runtime

- Static frontend served by Cloudflare Pages (`dist`)
- Pages Functions API boundary under `functions/api/`
- API endpoints:
  - `/api/health`
  - `/api/airport?icao=KJFK`
  - `/api/airport-location?icao=KJFK`
  - `/api/metar?icao=KJFK`
- Dedicated Worker API backend:
  - `workers/metar-proxy/` (service name: `runway-picker-metar-api`)
  - Uses KV namespace binding `METAR_CACHE`

Every lookup crosses the Pages Functions boundary to the Worker. The Worker contacts a provider only when it has no fresh cached copy or cached not-found result, and only from the request that holds that key's refresh lease. The 15-minute scheduled refresh also contacts providers for hot METAR and airport entries; see [docs/cache-architecture.md](./docs/cache-architecture.md).

```mermaid
sequenceDiagram
  participant Browser
  participant Pages as PagesFunctions
  participant Worker as MetarWorker
  participant AvWx as AviationWeather
  participant AirportDb as AirportDB

  Browser->>Pages: GET /api/airport?icao={primary}
  Pages->>Worker: METAR_API /api/airport
  opt No fresh cached copy
    Worker->>AirportDb: GET /api/v1/airport/{icao}
  end
  opt Four-character primary code
    Browser->>Pages: GET /api/metar?icao={primary}
    Pages->>Worker: METAR_API /api/metar
    opt No fresh cached copy
      Worker->>AvWx: GET /api/data/metar
      opt No METAR report
        Worker->>AvWx: GET /api/data/stationinfo
      end
    end
  end
  opt User enters an alternate after a three-character code or missing METAR
    Browser->>Pages: GET /api/metar?icao={alternate}
    Pages->>Worker: METAR_API /api/metar
    opt No fresh cached copy
      Worker->>AvWx: GET /api/data/metar
      opt No METAR report
        Worker->>AvWx: GET /api/data/stationinfo
      end
    end
    Browser->>Pages: GET /api/airport-location?icao={reporting station}
    Pages->>Worker: METAR_API /api/airport-location
    opt No fresh cached copy
      Worker->>AirportDb: GET /api/v1/airport/{icao}
    end
  end
```

`/api/airport-location` runs only for the alternate-METAR distance check. That resource is cached, but it stays off the hot scheduler.

See setup details in [docs/cloudflare-setup.md](./docs/cloudflare-setup.md).
Cache design details are documented in [docs/cache-architecture.md](./docs/cache-architecture.md).
Cache refresher operations runbook is in [docs/cache-refresh-operations.md](./docs/cache-refresh-operations.md).
Security controls are documented in [docs/security-hardening.md](./docs/security-hardening.md).

## CI/CD workflows

- `CI`:
  - `validate`: typecheck, lint, coverage-gated tests, build
  - `security`: secret scan, workflow lint, dependency audit
  - `quality-report`: coverage + cyclomatic complexity report artifacts
  - `codeql`: static code analysis
- `Dependency Health`: weekly `npm audit` + `npm outdated` report artifact/summary
- Dependabot:
  - weekly grouped npm updates (minor/patch consolidated; majors consolidated)
  - weekly grouped GitHub Actions updates
- `Conventional PR Title`: validates the title from the PR event using the base branch workflow. The repository Actions event policy must allow `pull_request_target` for `.github/workflows/pr-title-conventional.yml` only. Keep this workflow metadata-only, with no checkout, repository token permissions, or secrets.
- `Release Create`: after successful `CI` push checks on `main`, computes the next semver from Conventional Commits and production dependency changes:
  - `BREAKING CHANGE` or `!` => major
  - `feat` => minor
  - `fix`/`perf` => patch
  - changes to locked runtime dependencies or production build and deploy tooling (Vite and Wrangler), including transitive changes => patch
  - test- or lint-only dependency changes and other non-release commits => no release

  The dependency check compares the lockfile at the last published release with the candidate commit. Keep the production tooling list in `scripts/release-dependencies.mjs` aligned with the production workflow.
- `Release Create` publishes a GitHub Release using `RELEASE_AUTOMATION_TOKEN` (bot/App token)
- GitHub autogenerated release notes are structured by `.github/release.yml`
- `Deploy Preview`: after PR CI succeeds, a trusted `workflow_run` job downloads the immutable `dist` artifact, waits for `preview` environment approval, deploys only static Pages assets, and comments the URL. PR code never receives Cloudflare or AirportDB credentials.
- `Release Create`: after publishing a stable release for the exact successful `main` commit, directly runs the Pages and Worker production deployment jobs. Each job targets the protected `production` Environment, so production secrets are scoped to the deployment job itself.
- `Production Deployment Preflight`: manually verifies that the protected `production` Environment provides every required deployment secret and variable, reporting presence only (never values).
