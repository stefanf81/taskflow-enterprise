# The upstream contract and porting from web

What this app consumes from [stefanf81/taskflow-enterprise](https://github.com/stefanf81/taskflow-enterprise)
("upstream"), how it is kept in step, and how a web feature is ported.

## Upstream is the source of truth

The Spring Boot backend and the Angular web app upstream own the API, the booking rules, the
design tokens and the features. This repository is a consumer:

| Upstream decides | Here it is | Changed by |
| --- | --- | --- |
| The API: endpoints, DTOs, error bodies, security (`api/openapi.json`, reviewed baseline) | `api/openapi.json` (vendored, read-only) | `npm run upstream:sync` |
| Request/response validators and the generated DTO types (`@taskflow/schemas`, incl. `src/generated/`) | `shared/schemas/` (vendored, read-only) | `npm run upstream:sync` |
| Booking rules and time helpers both clients apply (`@taskflow/domain`) | `shared/domain/` (vendored, read-only) | `npm run upstream:sync` |
| Design tokens (`@taskflow/theme`, `tokens.json`) | `shared/theme/` (vendored, read-only) | `npm run upstream:sync` |
| The decisions behind them | `docs/adr/ADR-*.md` (vendored, read-only) | `npm run upstream:sync` |
| The backend the E2E suites run against | `upstream.json` `backendImage` (signed GHCR image, by digest) | `npm run upstream:sync -- --image <tag>` |
| Features and screens | `src/` ports of the web files named in `src/component-map.json` | a port (below) |

`upstream.json` pins one upstream commit (`ref`) and lists every vendored path. `npm run
upstream:check` (CI: `upstream-sync.yml`, "Upstream contract", on every push and pull request)
fails when any vendored file differs from upstream at that commit, when a web path in the
component map does not exist there, or when the pinned backend image was built from a commit whose
`api/openapi.json` differs.

**Never edit a vendored file here.** A contract or rule change starts upstream: a backend DTO or
endpoint change goes through upstream's contract workflow (`api:spec:update`, `sync:api-types`,
the hand-written schema, the parity spec, OpenAPI security docs) and is merged there first. Then:

1. `npm run upstream:status` — what changed upstream since the pin: vendored files (contract to
   sync) and web files the component map names (features to port).
2. `npm run upstream:sync` (default: upstream `main`; `-- --ref <sha>` for a specific commit) —
   replaces the vendored paths, pins the new commit, and lists the mapped web files that changed.
   Add `-- --image <tag>` (usually `latest`) when the API changed, so E2E runs a backend that
   serves the new contract; `upstream:check` fails until the image's `api/openapi.json` matches.
3. Bring the app in line: the API modules (`src/features/*/*.ts`, `src/core/*/*.ts`) and
   `src/api/contracts.ts`, `src/api/publicEndpoints.ts` for a new public endpoint, screens for new
   fields. `npm run lint` catches type changes from the regenerated `api-types.ts`.
4. `npm ci`, or `npm install` when a `shared/*/package.json` changed (commit the updated lockfile), `npm run lint:all`, `npm test`,
   `npm run upstream:check`. Commit `upstream.json` and the copies together with the app changes,
   in one pull request titled after the upstream change.

If upstream's change breaks the app and cannot be adapted to, fix it upstream (or pin an older
`--ref`); do not patch the copy.

## What the vendored packages contain

- `api/openapi.json`: the reviewed, canonical OpenAPI contract. Every 4xx/5xx body is
  `ErrorResponse`, except the 401/403 of an authenticated operation, which the filter chain answers
  without a body; `cookieAuth` (web) and `bearerAuth` (this app, `POST /api/v1/auth/mobile/login`)
  are alternatives, and public operations carry `security: []`. Content types are
  `application/json`.
- `shared/schemas/src/generated/api-types.ts`: the API DTO types generated upstream from the
  baseline; `src/types/api.ts` only re-exports them (`export type *`). Response DTOs have every
  field typed as present, because the validators fill in omitted ones.
- `shared/schemas/src/generated/api-responses.ts`: structural zod/mini contracts of every response
  DTO, which upstream's parity spec compares with the hand-written validators in
  `shared/schemas/src/*.ts` (enums, lengths, "omitted means empty" defaults). zod objects drop keys
  they do not list, so a new response field is only visible here once upstream added it to a
  validator. `@taskflow/schemas` has `"sideEffects": false`: a schema module never does anything at
  import time.
- `shared/schemas/src/errors.ts`: `apiErrorMessage` reads RFC 9457 `detail`, then the legacy
  `message`, never the bare problem `title`.
- `shared/domain/` (`@taskflow/domain`): opening days and the booking window (`ShopRules`,
  `isOpenOn`, `isWithinBookingWindow`, `openingHoursRows`), `isCustomerCancellable`,
  `NO_PREFERENCE_BARBER`, `normalizePublicId`, `shopWallClock`, the `HH:mm` helpers, the calendar
  ranges and `rescheduleDates`/`openSlotsOn`. Never hard-code the shop's values: `GET
  /api/v1/appointments/public/shop` reports the time zone, `maxAdvanceDays` and `openingHours`;
  the app reads them through `src/core/shop/useShopInfo.ts` and falls back to
  `DEFAULT_SHOP_RULES` until it answers. Port a rule by using it, never by copying it.
- `shared/theme/tokens.json` (`@taskflow/theme`): the palette, semantic colours, radii, shadows and
  font of both clients; the app reads `palette`, `semantic` and `withAlpha` through
  `src/theme/colors.ts`. No hex or `rgba(…)` literals in screens. Upstream checks WCAG AA contrast.
- `src/utils/time-utils.ts`: the app's one import point for time helpers (the shared ones
  re-exported from `@taskflow/domain`, plus the wizard's slot-selection helpers).

Upstream tests the vendored packages (Vitest, `tsc`); this repository does not run those suites (no
Vitest here). The app's own `tsc` and Jest cover how it uses them.

## Porting a feature from web

The web app is the reference implementation. Use the `port-from-web` skill
(`.claude/skills/port-from-web/SKILL.md`, also `.opencode/skills/port-from-web.md`):

1. Find the files: `src/component-map.json` maps each feature's upstream web files
   (`frontend/…`, at the pinned commit) to the mobile files. `npm run upstream:status` lists the
   mapped web files that changed since the pin.
2. Read the web change at the pinned commit (or the newer one you are syncing to), not from
   memory: `git show <ref>:frontend/src/...` in a clone of upstream, or GitHub.
3. Translate it (state, templates, theme, tests) following the skill's rules; reuse
   `@taskflow/domain` rules and `@taskflow/schemas` validators instead of re-implementing them.
4. Keep the component map current when files move or a feature is added
   (`npm run check:component-map`; `npm run upstream:check` checks the web side).
5. Verify: `npm run lint:all`, `npm test`.

A mobile-only behaviour (native sharing, SecureStore, TLS pinning, offline handling) needs no web
counterpart, but a difference in what the user can do or see is a parity gap: raise it upstream
rather than diverging silently.
