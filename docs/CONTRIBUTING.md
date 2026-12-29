# Contributing to TaskFlow

## Quick Start

### Prerequisites

- Git
- OpenJDK 25 (the Gradle wrapper supplies Gradle 9.9.4)
- Node.js 26.15.1 and npm 12.2.3 (.nvmrc pins the Node version)
- Docker Desktop with a running daemon for the Docker stack and PostgreSQL tests
- At least 5 GB available to Docker Desktop for the full Compose stack
- OpenSSL, needed to create the local Compose RSA key pair

The React Native / Expo mobile app is developed in its own repository,
[stefanf81/taskflow-mobile](https://github.com/stefanf81/taskflow-mobile). It vendors `shared/*` and `api/openapi.json` from here: treat changes to them
as changes to a published contract (`docs/agents/contracts.md`).

### Clone & Setup

```bash
git clone <repo-url>
cd taskflow
```

### Environment

```bash
cp .env.example .env
# Set POSTGRES_PASSWORD and SPRING_SECURITY_PASSWORD.
# For Docker Compose, generate and paste the required Base64 DER RSA keys as
# described in .env.example before starting the stack.
```

The root `.env` is required by Docker Compose and is ignored by Git. It is not
required for `./gradlew bootRun`, which uses the H2 development profile and
ephemeral signing keys by default.

### JavaScript Dependencies

Run these commands from the repository root. `frontend`, `shared/schemas`, `shared/domain` and
`shared/theme` are npm workspaces with a single root `package-lock.json`, so one `npm ci` installs
all of them (dependencies are hoisted to the root `node_modules`).

```bash
npm ci
npm run sync:api-types:check
```

`overrides` and `allowScripts` only take effect in the **root** `package.json`; do not add
them to a workspace. A package that a hoisted tool consumes as a peer (for example `jsdom`
for the frontend's Vitest) must resolve to the same version from the tool's location as from the
app: pin the version the hoisted tool needs in the root `devDependencies`.

Keep Knip's `k6` exception for that externally supplied tool. The dependency-only
scan can call them redundant, but a full scan needs them to avoid false positives.

`npm run check:dependency-tree` (part of `lint:all`, and run by CI after every install) reads
`npm ls --all` and fails when any package resolves a dependency outside the range it declares.
`npm ci` does not check this, so it is the only guard against one workspace's hoisted version
serving another workspace's tools. Peer mismatches that cannot be fixed are listed, with a reason, in
`KNOWN_PEER_MISMATCHES` in `scripts/check-dependency-tree.js`. Regenerate the lockfile with
`npm install`; never hand-edit or merge lockfiles.

Before reading the tree, the same script checks `package-lock.json` itself: every installed
package needs a `resolved` URL and an `integrity` hash, and the URL must be
`https://registry.npmjs.org/`. Only workspaces, workspace
links and packages bundled inside another tarball are exempt. A lockfile that fails this was
regenerated wrongly (Renovate lock file maintenance produced one on 2026-11-09, PR #195): do not
merge it; regenerate it. Its tests: `npm run test:dependency-tree`.

Security overrides live in the root `package.json` `overrides` and are pinned exactly (Renovate's
`rangeStrategy: pin`). npm does not re-resolve a lockfile entry that still satisfies its range when
an override is added; check `npm ls <package> --all` afterwards, since a nested copy can stay on the
old version. Re-resolve the overridden packages with `npm update <package>...`: deleting their
lockfile entries and running `npm install` leaves them missing. A lockfile that already lost them is
not repaired by `npm update` either; restore it first (`git checkout origin/main -- package-lock.json`).

Renovate deletes those entries itself, so for overrides it only changes `package.json` (group
"npm overrides", `skipArtifactsUpdate`), and `Check dependency tree` fails until you finish the pull
request on its branch:

```bash
npm update <package>...          # every package the pull request updates
npm ci && npm run check:dependency-tree
```

Commit `package-lock.json` to the branch. Renovate then leaves the branch alone.

Two overrides are not security fixes: `rolldown` and `rolldown-plugin-dts`. `@angular/build` 22.3.x
pins `rolldown-plugin-dts` 0.30.x, which depends on the deprecated `dts-resolver` (an
`npm warn deprecated` line on every fresh install); 0.31.0 dropped it, but needs `rolldown` ^1.5.0,
while Angular pins `rolldown` 1.3.1, so both move. `rolldown-plugin-dts` runs only in Angular's
library builder, which this application never uses, but `rolldown` also runs in production builds:
Angular's chunk optimizer post-processes the lazy chunks with it (three or more lazy chunks;
`NG_BUILD_OPTIMIZE_CHUNKS`). Compared with 1.3.1, the release bundle came out with 59 of 63 files
identical apart from chunk names and the rest differing only in equivalent minifier output (2026-12-18).
Remove both overrides once an `@angular/build` release pins `rolldown-plugin-dts` 0.31 or later.

### Backend (Spring Boot 4.2.1)

```bash
./gradlew test           # Unit and Spring-context tests on PostgreSQL (needs Docker)
./gradlew build          # Compile, test, and package the application
./gradlew bootRun        # Start backend on :8080 (uses H2 in-memory DB for dev)
./gradlew testcontainersTest # PostgreSQL parity tests; Docker must be running
./gradlew containerConfigTest # Dockerfile/compose/nginx/workflow guards (also run by check)
```

### Frontend (Angular 22)

```bash
# Dependencies come from the single `npm ci` at the repository root
(cd frontend && npm start) # Dev server on :4200 (proxies /api to :8080)
```

Install the browser required by Playwright once per machine:

```bash
(cd frontend && npx playwright install chromium)
# Linux CI or Linux workstations may use:
# (cd frontend && npx playwright install --with-deps chromium)
```

### Full-Stack Docker

```bash
./scripts/start-docker.sh  # Builds and starts all services via docker-compose (set a unique SPRING_SECURITY_PASSWORD in .env)
./scripts/stop-docker.sh   # Stops all docker-compose services
./scripts/verify.sh        # Full verification on a fresh stack it starts and always tears down
```

### Testing

```bash
./gradlew test              # Backend tests on PostgreSQL (Docker, or TASKFLOW_TEST_POSTGRES_URL)
./gradlew testcontainersTest # PostgreSQL tests (requires Docker)
cd frontend && npm test     # Frontend unit tests
cd frontend && npm run e2e  # Playwright E2E tests (starts its own dev server; see SMTP setup below)
cd frontend && npm run e2e:docker  # Playwright E2E with auto-spinup and teardown of Docker stack
./scripts/verify.sh --quick  # Lint, formatting, types, OpenAPI baseline, unit tests, backend check
./scripts/verify.sh          # Also PostgreSQL tests, the image build and production-ingress Playwright
```

For the full Playwright suite against a manually started backend, run a disposable Mailpit inbox
with SMTP on `127.0.0.1:1025` and its HTTP API on `127.0.0.1:8025`. Start the backend with
`APP_NOTIFICATION_GATEWAY=smtp`, `APP_NOTIFICATION_SMTP_HOST=127.0.0.1`,
`APP_NOTIFICATION_SMTP_PORT=1025`, `APP_NOTIFICATION_SMTP_FROM=bookings@example.test` and
`APP_NOTIFICATION_SMTP_START_TLS=false`. The Docker E2E stack and CI supply this inbox automatically.

Full mode refuses to start while Compose containers exist or the Compose ports are taken
(stop them with `./scripts/stop-docker.sh`), builds a fresh stack, and always tears it down again,
keeping the named volumes; E2E may change data in them. `--stop-docker` is a compatibility
no-op. Full mode needs `psql` on `PATH` (macOS: Homebrew `libpq`); Rancher Desktop users see
docs/agents/gotchas.md for the Testcontainers socket override. Neither mode formats or
regenerates files. `node --test scripts/verify.test.cjs` tests the script itself.

`./scripts/start-docker.sh` builds the backend and frontend locally, builds the images,
and pulls `hadolint/hadolint` for Dockerfile linting on the first run. It needs
the configured `.env`, a running Docker daemon, and the resources listed above.
Compose builds the Dockerfile's `local` target for the host architecture, so
Apple Silicon and Intel/AMD machines both get a native image. The production
variant is the `prod` target, which CI builds for `linux/amd64`; build it by
hand with `docker build --platform linux/amd64 --target prod .` so Apple Silicon
does not produce an arm64 image.

### API Contract Changes

`api/openapi.json` is the reviewed API baseline. After an intentional endpoint or DTO change:

```bash
./gradlew bootRun                  # in a separate terminal; the OpenAPI docs need admin auth
npm run api:spec:update            # refresh the baseline from the live backend
npm run sync:api-types             # regenerate the shared API types and response contracts
npm run sync:api-types:check       # confirm the generated files are committed and current
```

CI compares the live document with the baseline and fails on unreviewed changes. The rules
(hand-written validators, `@Nullable` response fields, public operations in the security
documentation) are in [docs/agents/contracts.md](agents/contracts.md). The mobile repository
vendors the baseline and `shared/*`: keep changes additive where possible, and mark a breaking one
`BREAKING (mobile):` in the commit or PR so the app can follow.

### Admin SSE Changes

The rules for the admin event stream (no customer data, after-commit delivery, cookie
authentication, testing through Nginx) and its focused tests are in
[docs/agents/backend.md](agents/backend.md) ("Admin SSE").

### Code Quality

- Frontend: Prettier (100 char width, single quotes). Run `npx prettier --write .` in `frontend/`.
- Backend: SpotBugs, ArchUnit, JaCoCo (80% coverage minimum).
- Security: OWASP Dependency Check (fails on CVSS >= 7).
- API contracts: The OpenAPI baseline and generated client type files must both be current.

### Dependency Updates

Renovate creates dependency-update PRs on Mondays and on demand. Do not manually
update a Renovate branch. Patch, pin, and digest updates may automerge only after
the required CI checks pass and a 3-day release quarantine soak period elapses;
minor, major, and weekly lock-file-maintenance updates require review. Security
vulnerability fixes bypass the quarantine soak to ensure prompt patching.

The following ecosystems are intentionally grouped because their members are
version-coupled: Angular/toolchain, Tailwind CSS, Zod across workspaces, Spring Boot
plugin/BOM, Flyway, Hibernate, Log4j, Jackson (including BOMs), Tomcat Embed,
OpenTelemetry, Testcontainers, Byte Buddy, SLF4J, and GitHub Actions.

## Project Structure

- `src/` — Spring Boot backend (Java 25, Gradle)
- `frontend/` — Angular 22 SPA (TypeScript, Tailwind CSS)
- `shared/schemas/` — Shared Zod validation schemas (`@taskflow/schemas`)
- `shared/domain/` — Booking rules and time helpers shared by both clients (`@taskflow/domain`)
- `shared/theme/` — Design tokens shared by both clients (`@taskflow/theme`)
- `api/` — Canonical OpenAPI contract baseline (`api/openapi.json`)
- `scripts/` — Monorepo utility, benchmarking, and contract scripts
- `docs/adr/` — Architecture Decision Records
- `docs/` — Engineering backlog, deployment manifests, and CI rationale

## Branches & PRs

- Main branch: `main`
- Create feature branches from `main`
- PRs require the CI gates listed in [docs/ci/README.md](ci/README.md). The OWASP
  dependency scan is not a PR check; run `./gradlew dependencyCheckAnalyze` explicitly.
