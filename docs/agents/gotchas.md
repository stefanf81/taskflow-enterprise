# Gotchas

Things that bite in this repository. The mobile entries are carried over from upstream
`docs/agents/gotchas.md`; `§n` references are upstream `docs/BENCHMARKS.md`.

## The split from upstream

- **A red "Upstream contract" check after editing `shared/` or `api/`** is the check working: those
  files are byte-identical copies of upstream. Revert the edit, make the change upstream, then
  `npm run upstream:sync`. The same holds for the vendored ADRs under `docs/adr/`.
- **`upstream:check` fails on the backend image after a sync** when the API changed upstream but the
  pinned `backendImage` was built from an older commit: publish a new image upstream
  (`pushdockerimage.yml`, from `main`), then `npm run upstream:sync -- --image latest`. E2E would
  otherwise test the new client against the old server.
- **The upstream tests of `shared/` do not run here**: `@taskflow/domain` and `@taskflow/theme` run
  their Vitest suites and upstream's parity spec checks the validators against the generated
  contracts. A sync whose upstream CI was red is a red sync; check upstream's run of the commit you
  pin.
- **Renovate leaves `shared/` alone** (`ignorePaths`): its manifests (e.g. the zod range of
  `@taskflow/schemas`) move only with a sync. A major update here that the vendored packages do not
  accept yet has to wait for upstream.
- **The component map's web paths are upstream paths** (`frontend/…` at the pinned commit), so
  `npm run check:component-map` alone checks only the mobile side; `npm run upstream:check` checks
  both.
- **The backend for local runs is the pinned image** (`npm run backend:start`, `localhost:8080`,
  default profile, H2 with demo data). For PostgreSQL/Redis/nginx behaviour (`:4200`), run
  upstream's `./start-docker.sh` in a checkout of upstream.

## App behaviour

- **Client HTTP caches obey `max-age`, not query invalidation**: the app's native stack (OkHttp
  10 MB disk cache on Android, shared NSURLCache on iOS) answers a fresh response from disk, so
  TanStack `invalidateQueries` never reaches the server. Anything the app refetches after its own
  mutation (busy slots after a booking, ratings after a review) must be `no-cache` upstream (ETag
  keeps it a `304`); `busySlots` used to be `30 s private` and showed a just-booked slot as free.
  Personal data must be `no-store` — `no-cache` still writes it to disk, where it outlives logout
  (§44). These headers are the backend's: a stale screen after a mutation is fixed upstream.
- **Mobile query tuning**: `staleTime 0→60_000` cuts refetch ~50% — but raising further risks
  showing stale `DENIED` slots; the `busySlots` response is `no-cache` (revalidated every time), so
  an invalidation always reaches the server. `timeout 10000` exceeds the server's worst case for
  **one** query (Hikari `connection-timeout` 4 s to get a connection + JPA query timeout 5 s;
  `validation-timeout=1000`) — don't lower it below that. These are per-phase limits, not a
  whole-request deadline: a request that runs several queries (or waits on Redis or a lock) can
  still outlast the client's 10 s, and nginx's `proxy_read_timeout 30s` only bounds silence between
  reads. E2E builds use 30 s (`apiTimeoutMs`, `e2e/README.md`).
- **The React Compiler bails out silently** on a component that breaks the Rules of React;
  `__tests__/reactCompiler.test.ts` fails on any bail-out and on a component file it compiled
  nothing in.
- **Never call zod's `toJSONSchema` or `z.core.compile`**: `metro/zodLocales.js` replaces them (and
  zod's locales) with empty modules in the bundle; Jest mirrors it with a `moduleNameMapper`.
- **Credentials change only through `storage.startSession`/`rotateSession`/`clearSession`**
  (session epoch, ADR-023), never the single setters; tests that seed the `expo-secure-store` mock
  reset it with `storage.clearSession()` first.
- **A test file cannot turn off the testing library's auto-cleanup**: `test/setup.ts` imports
  `@testing-library/react-native` first, so its `afterEach(cleanup)` runs before the
  uncaught-render-error check (a render error from teardown then fails the right test). Importing
  `pure` or `dont-cleanup-after-each` in a test file comes too late; `RNTL_SKIP_AUTO_CLEANUP` set
  before setup is the only switch, and it also drops the library's act-environment setup.
- **No bulk Prettier runs**: the app has no `.prettierrc`; follow the existing style (single
  quotes).
- **A vendored patch tarball rebuild changes its bytes**: refresh `package-lock.json`'s integrity
  for it (`vendor/README.md`) and check with an empty npm cache.
- **Android Detox builds use JDK 21** (`.detoxrc.js` points at Homebrew's `openjdk@21` on Apple
  Silicon); JDK 25 fails React Native's CMake configuration. The backend needs 25.
