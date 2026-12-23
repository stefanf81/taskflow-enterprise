# @taskflow/schemas

Shared Zod validation schemas and TypeScript types for the **TaskFlow Enterprise** ecosystem.

## Overview

`@taskflow/schemas` is a local workspace package (`shared/schemas/`) providing single-source-of-truth runtime validation schemas and static types shared across:
- **Web Frontend (`frontend/`):** Validates HTTP API request payloads, incoming `httpResource` API responses, and Server-Sent Events (SSE).
- **Mobile Application (separate repository):** Vendors a read-only copy of this package (and `api/openapi.json`) pinned to a commit of this repository, and validates its Axios REST responses and form inputs with it. This package is therefore a published contract: a renamed export, a stricter check or a changed message is a breaking change for the mobile app (see `docs/agents/contracts.md`).

## Structure

```text
shared/schemas/
├── src/
│   ├── index.ts        # Re-exports all schemas and types
│   ├── appointment.ts  # Booking creation, updates, SSE events, and dashboard models
│   ├── admin-calendar.ts # The owner's calendar
│   ├── auth.ts         # Login, registration, and user identity models
│   ├── catalog.ts      # Services and barber catalog models
│   ├── errors.ts       # Error bodies
│   ├── formats.ts      # Shared field formats
│   ├── review.ts       # Customer reviews and barber ratings models
│   ├── shop.ts         # Shop clock, rules and opening hours
│   ├── storefront.ts   # Retail products and the announcement
│   └── generated/      # Structural response contracts generated from api/openapi.json (not exported)
└── package.json
```

## Usage

### Installation in Consumer Packages

`shared/schemas` is an npm workspace of the repository root. `frontend/package.json` depends on
it as `"@taskflow/schemas": "*"`, which npm satisfies with the local workspace (a symlink in the
root `node_modules`). The mobile repository declares the same dependency against its vendored copy:

```json
"dependencies": {
  "@taskflow/schemas": "*"
}
```

> **Important:** Run `npm ci` once at the repository root. It installs every workspace from the single root lockfile; no per-package install order is needed.

### Consuming in TypeScript

```typescript
import {
  appointmentCreateSchema,
  appointmentResponseSchema,
  type AppointmentCreateRequest,
  type AppointmentResponseItem
} from '@taskflow/schemas';

// Runtime validation
const validatedPayload = appointmentResponseSchema.parse(rawApiResponse);

// Static typing
function submitBooking(req: AppointmentCreateRequest) {
  appointmentCreateSchema.parse(req);
  // ...
}
```

## Conventions (`zod/mini`)

The schemas are written with `zod/mini`, the functional API of the same `zod` 4 package (ADR-019). The classic chainable API cannot be tree-shaken and was 112 KiB of the web app's 216 KiB `main` chunk; `zod/mini` keeps only what is used.

- Build schemas with functions and checks: `string().check(trim(), minLength(1, 'Name is required'), maxLength(100))`, `optional(x)`, `nullish(x)`, `array(x)`, `union([...])`, `object({...}).check(refine(fn, { path, message }))`. Classic methods such as `.min()`, `.optional()` or `.array()` do not exist on these schemas (the type checker rejects them).
- Keep the order of checks: it decides which issue comes first, and both clients show `issues[0]`.
- Fields the backend omits but the clients treat as text use `omittedAsEmptyString()` (`nullish` piped into `""`).
- Lists have exported schemas (`serviceItemResponseListSchema`, `publicBarberResponseListSchema`, `barberResponseListSchema`, `barberRatingResponseListSchema`, `notificationOutboxResponseListSchema`, `barberTimeOffResponseListSchema`). Use them instead of building `array(...)` at the call site, so each list schema is created once. Add one next to any new item schema that is returned as a list.
- `parse`, `safeParse`, `.shape` and Standard Schema (`~standard`) work as before, so Angular `httpResource` parsing and `react-hook-form`'s `zodResolver` need no changes.

## Quality Gates

This package has no tests of its own: the frontend's type check and unit tests (including the parity specs against `src/generated/`) cover it.

```bash
# from the repository root
npm ci
npm run lint:all
npm run test:frontend
```

Always install the whole workspace. `npm ci --workspace shared/schemas` deletes the root `node_modules` and reinstalls this package only.
