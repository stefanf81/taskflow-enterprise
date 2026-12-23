# TaskFlow Workspace Utility Scripts

This directory contains utility, benchmarking, and CI/CD security automation scripts used across the TaskFlow monorepo.

## Scripts Inventory

| Script | Runtime | Description |
| :--- | :--- | :--- |
| `start-docker.sh` | Bash | Builds and starts the local stack (`npm run docker:start`); `--e2e` selects the local Playwright override. |
| `stop-docker.sh` | Bash | Stops the local stack and preserves volumes (`npm run docker:stop`). |
| `verify.sh` | Bash | Runs local verification (`npm run verify:all`); `--quick` skips the full-stack E2E run and parity tests. |
| `check-openapi-contract.js` | Node.js | Fetches `/v3/api-docs` from a running backend, canonicalizes key ordering, and validates or writes the canonical `api/openapi.json` contract baseline. |
| `sync-api-types.js` | Node.js | Deterministically generates the API DTO types (`shared/schemas/src/generated/api-types.ts`, re-exported by both clients' `types/api.ts`) and the response contracts (`api-responses.ts`) from `api/openapi.json`. |
| `check-component-map.js` | Node.js | Fails when a path in `frontend/src/component-map.json` does not exist (part of `lint:all`). |
| `check-dependency-tree.js` | Node.js | Fails when an installed npm package is outside the range that asks for it (part of `lint:all`). |
| `check-verification-ports.cjs` | Node.js | Checks that the ports `verify.sh` needs are free. |
| `zap2sarif.py` | Python 3 | Parses OWASP ZAP DAST API and Web JSON reports and converts them to SARIF format for GitHub Advanced Security ingestion. |
| `zap_scan_health.py` | Python 3 | Reads the scanned backend's `http_server_requests` counters after a DAST run and reports whether the scan exercised the application (enough requests served, an admin-only URI answered 2xx) and how many requests ended in 5xx. Used by the `zap-report` action. |
| `benchmark-cds-startup.sh` | Bash | Measures Spring Boot cold-start latency with and without the Java 25 AOT cache (`application.aot`); also supports older CDS images. |
| `benchmark-glibc-tuning.sh` | Bash | Generates load sweeps via `hey` and measures container RSS memory across glibc allocator configurations (`MALLOC_ARENA_MAX=2` vs defaults). |
| `prepare-booking-time-migration.sh` | Bash | K8s PreSync job script used by GitOps to backfill and zero-pad 4-character appointment times (`H:mm` → `HH:mm`) prior to SQL `TIME` column conversion. |

---

## Detailed Usage

### 1. OpenAPI Contract Management

#### Validate Contract Baseline
Checks whether the checked-in `api/openapi.json` is canonical and formatted correctly:
```bash
npm run api:spec:check
# Runs: node scripts/check-openapi-contract.js api/openapi.json
```

#### Update Contract Baseline from Running Backend
Fetches the live OpenAPI specification from a running local backend (`:8080`), authenticates with admin credentials, and updates `api/openapi.json`:
```bash
npm run api:spec:update
# Runs: node scripts/check-openapi-contract.js --write --auth http://localhost:8080/v3/api-docs
```

#### Generate / Check Client TypeScript Types
Generates the client contracts in `shared/schemas` (used by the web app here and vendored by the mobile repository):
```bash
npm run sync:api-types
# Runs: node scripts/sync-api-types.js api/openapi.json
```

Verify that client types are synchronized and not stale (fails in CI if stale):
```bash
npm run sync:api-types:check
# Runs: node scripts/sync-api-types.js --check api/openapi.json
```

---

### 2. DAST & Security Scanning SARIF Converters

#### Convert OWASP ZAP Reports
```bash
python3 scripts/zap2sarif.py <path-to-zap-report.json> <output.sarif>
```

---

### 3. Performance & Benchmark Scripts

#### Benchmark JVM CDS Cold Start
`IMAGES` is required; the script's header lists the optional variables.
```bash
IMAGES="taskflow-backend:before taskflow-backend:after" ./scripts/benchmark-cds-startup.sh
```

#### Benchmark glibc Memory Allocator (`MALLOC_ARENA_MAX`)
`IMAGE` and `LABEL` are required. It starts its own Compose stack and refuses to run when one exists.
```bash
IMAGE=taskflow-backend:latest LABEL=ubuntu-default ./scripts/benchmark-glibc-tuning.sh
```
