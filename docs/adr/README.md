# Architecture Decision Records

The ADRs in this folder are **verbatim copies** of the upstream records in
[stefanf81/taskflow-enterprise](https://github.com/stefanf81/taskflow-enterprise/tree/main/docs/adr),
vendored at the commit pinned in [`upstream.json`](../../upstream.json) because the app's code and
docs rely on them. They are read-only here: `npm run upstream:check` fails when one differs from
upstream, and `npm run upstream:sync` refreshes them. Paths inside them (`mobile/…`, `frontend/…`,
`src/main/…`) are upstream's layout; in this repository `mobile/` is the root.

| ADR | Why the app cares |
| --- | --- |
| [ADR-006](ADR-006-react-native-expo-mobile-migration.md) | The React Native / Expo stack itself |
| [ADR-007](ADR-007-mobile-bearer-authentication.md) | Bearer login (`/auth/mobile/login`), SecureStore, no cookie jar |
| [ADR-008](ADR-008-openapi-contract-baseline.md) | `api/openapi.json` as the reviewed contract baseline |
| [ADR-014](ADR-014-resolve-no-preference-at-booking.md) | The "No Preference" barber is resolved by the server |
| [ADR-015](ADR-015-bind-idempotency-replay.md) | Idempotency keys of booking attempts |
| [ADR-019](ADR-019-zod-mini-shared-schemas.md) | zod/mini shared schemas and their check order |
| [ADR-023](ADR-023-rotating-refresh-sessions.md) | Rotating refresh tokens and the session epoch |

A decision that only concerns this app (its build, navigation, native modules) gets its own record
here, numbered `ADR-M001…` so it never collides with upstream's numbering.
