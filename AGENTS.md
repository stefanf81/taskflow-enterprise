# TaskFlow Mobile — Agent Instructions

React Native / Expo client of the TaskFlow barbershop booking platform. This file is the short
version; the detail (and the reasoning behind each rule) lives in `docs/agents/`. Read the matching
file before changing that area.

## Upstream is the source of truth

The Spring Boot backend and the Angular web app in
[stefanf81/taskflow-enterprise](https://github.com/stefanf81/taskflow-enterprise) ("upstream")
define the API, the booking rules, the design tokens and the features. This app **consumes** them:

- `api/openapi.json`, `shared/domain`, `shared/schemas`, `shared/theme` and the ADRs in `docs/adr/`
  are byte-identical copies of upstream at the commit pinned in `upstream.json`. **Never edit
  them here**; `npm run upstream:check` (CI "Upstream contract") fails if you do.
- A contract, schema, rule or token change is made and merged upstream first, then brought here
  with `npm run upstream:sync` (skill `sync-upstream`), then the app is adapted.
- Features are ported from the web app, which is the reference implementation (skill
  `port-from-web`, map in `src/component-map.json`). A behaviour difference users can see is a
  parity gap to raise upstream, not a local decision.
- E2E runs against upstream's signed backend image pinned in `upstream.json` (`backendImage`);
  this repository never builds a backend.

Agents: `.claude/agents/contract-guardian.md` reviews a diff against these rules;
`.claude/agents/web-parity-porter.md` ports a web change.

## Layout

| Path | What | Detail |
| --- | --- | --- |
| `App.tsx`, `index.ts`, `src/` | The app: `features/<name>/`, shared code in `core/<domain>/`, transport in `api/` | [mobile](docs/agents/mobile.md) |
| `__tests__/`, `test/`, `e2e/` | Jest suites, setup and `node:test` security suites, Detox | [mobile](docs/agents/mobile.md), [e2e/README.md](e2e/README.md) |
| `api/`, `shared/` | Vendored upstream contract and packages (`@taskflow/*` workspaces), read-only | [contracts](docs/agents/contracts.md) |
| `upstream.json` | Pinned upstream commit, vendored paths, E2E backend image | [contracts](docs/agents/contracts.md) |
| `plugins/`, `app.json`, `eas.json`, `metro/`, `metro.config.js` | Expo config plugins (TLS pinning), EAS, Metro rules | [mobile](docs/agents/mobile.md) |
| `scripts/` | `sync-upstream.mjs`, `start-backend.sh`, dependency-tree and component-map checks | |
| `vendor/` | Patched tarballs of dependencies without a fixed release | [vendor/README.md](vendor/README.md) |
| `.github/` | Workflows and composite actions | [ci](docs/agents/ci.md) |
| `docs/adr/` | Upstream ADRs (copies) and app-only ADRs (`ADR-M…`) | [docs/adr/README.md](docs/adr/README.md) |

Surprises are collected in [gotchas](docs/agents/gotchas.md).

## Commands

```bash
npm ci                    # app + vendored shared/* workspaces (one lockfile)
npm start                 # Metro / Expo
npm run lint              # tsc (app and tests)
npm test                  # node:test security suites + Jest
npm run lint:all          # lint + component map + dependency tree
npm run test:scripts      # node:test suites of scripts/ and .github/scripts/
npm run backend:start     # pinned upstream backend image on localhost:8080 (Docker); backend:stop
npm run upstream:status   # what changed upstream since the pin (contract to sync, web to port)
npm run upstream:sync     # refresh the copies from upstream main (-- --ref <sha>, -- --image latest)
npm run upstream:check    # copies byte-identical to upstream at the pin; mapped web paths exist
npm run deps:unused       # knip
npm run e2e:build && npm run e2e:test   # Detox iOS (…:android for Android), see e2e/README.md
```

Default dev credentials of the backend image are `admin` / `admin-password`.

## Rules that are easy to break

Upstream contract
- Never edit `api/`, `shared/` or a vendored ADR; change upstream, then `npm run upstream:sync`.
  Commit `upstream.json` with the copies and the app changes in one pull request.
- After a sync that changed the API, re-pin the backend image (`-- --image latest`) once upstream
  has published one from that commit; `upstream:check` fails while the image serves another
  `api/openapi.json`.
- Rules both clients apply (opening days, booking window, who may cancel, time helpers, calendar
  ranges, reschedule slots) come from `@taskflow/domain`; the shop's values from `/public/shop`
  (`useShopInfo`), never hard-coded. Port a rule by using it, never by copying it.
- Validate requests and responses at the transport boundary (`src/api/contracts.ts`) with
  `@taskflow/schemas`; API types come from `src/types/api.ts` (re-exports the generated ones).
- "No Preference" is `NO_PREFERENCE_BARBER` from `@taskflow/domain`; the server resolves it to a
  real barber (ADR-014), so never pick one on the device.

App
- Layout mirrors web (`src/features/<name>/`, shared code in `src/core/<domain>/`). A moved file
  updates `src/component-map.json` (`npm run check:component-map`).
- Public calls go through `src/api/publicEndpoints.ts` (method-aware allowlist mirroring the
  backend's `permitAll` rules): they never carry the token, and a 401 on them does not log out.
- Follow the Rules of React: the React Compiler bails out silently (`reactCompiler.test.ts`).
- Subscribe to the auth store with per-field selectors, never the whole store.
- Credentials change only through `storage.startSession`/`rotateSession`/`clearSession` (session
  epoch, ADR-023), never the single setters.
- Never call zod's `toJSONSchema` or `z.core.compile`: Metro stubs them out (`metro/zodLocales.js`).
- Colours come from `@taskflow/theme` through `src/theme/colors.ts`; no hex or `rgba(…)` literals.
- Import icons per set (`@expo/vector-icons/Ionicons`), never the barrel.
- A native module or config-plugin change needs a prebuild; `android/` and `ios/` are generated
  and git-ignored.
- `android.allowBackup: false` and the blocked permissions in `app.json` stay; a new use of a
  blocked permission unblocks it in the same change (`android-manifest-policy.test.cjs`).
- No customer data in logs or telemetry; telemetry is off unless the build sets a sample rate.
- No bulk Prettier runs (no `.prettierrc`); single quotes.

CI
- Pin every action to a full commit SHA with a `# vX.Y.Z` comment; zizmor fails on a tag ref.
- A job that must run after a skipped `needs` starts with `!cancelled()`, never `always()`.
- The E2E backend is the cosign-verified upstream image by digest; never add a backend build.
- Required checks run unfiltered on every pull request (`Mobile JavaScript`, `Android build and
  test`, `iOS simulator build`, `Upstream contract`); gate work inside them, not with `paths:`.

Dependencies
- One lockfile: `npm ci` to install; `npm install` only to change dependencies (also after a sync
  that changed a `shared/*/package.json`); never hand-edit or merge `package-lock.json`. `overrides` and
  `allowScripts` live in the root `package.json`; the `file:vendor/…` tarballs are referenced
  there. `npm run check:dependency-tree` fails on a dependency resolved outside its range.
- New versions age 3 days (CONTRIBUTING). Expo SDK packages move with `npx expo install --fix`.
- Renovate never updates `shared/`; its manifests move with upstream.

## Writing to this file

Keep `AGENTS.md` under ~10 KB. Put rationale and history in `docs/agents/*.md` or an app ADR
(`docs/adr/ADR-M…`), and leave only the rule and a pointer here.
