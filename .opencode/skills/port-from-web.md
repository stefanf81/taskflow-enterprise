---
name: port-from-web
description: Port a feature, UI or design change from the Angular web app in stefanf81/taskflow-enterprise (the source of truth) to this React Native / Expo app. Use when asked to sync, port or mirror a web feature, when upstream:status lists changed mapped web files, or when the mobile app lags behind the web app.
---

# Port a web change to mobile

The web app (`frontend/` in stefanf81/taskflow-enterprise, "upstream") is the reference
implementation. This app mirrors its features and behaviour; it does not invent its own.

## 1. Find the files

- `src/component-map.json` maps each feature's upstream web files (`frontend/…`) to the mobile
  files here (`src/…`). Examples:
  - Stylist cards: `frontend/src/app/features/booking/stylist-card/stylist-card.ts` ↔ `src/features/booking/StylistCard.tsx`
  - Booking wizard: `frontend/src/app/features/booking/booking-wizard.ts` (`.html`) ↔ `src/features/booking/BookingScreen.tsx` (+ `useBookingWizard.ts`, `bookingWizard.ts`)
  - Customer portal: `frontend/src/app/features/customer/customer-portal.ts` ↔ `src/features/customer/CustomerPortalScreen.tsx`
  - Admin dashboard: `frontend/src/app/features/admin/admin-dashboard.ts` ↔ `src/features/admin/AdminDashboardScreen.tsx`
  - Lookbook: `frontend/src/app/features/landing/lookbook/lookbook.ts` ↔ `src/features/landing/LookbookScreen.tsx`
- `npm run upstream:status` lists the mapped web files that changed since the pinned commit.
- Read the web code at a real commit, not from memory: a clone of upstream
  (`git show <sha>:frontend/src/...`) or GitHub. If the change also touched `api/` or `shared/`,
  run the `sync-upstream` skill first: the port builds on the synced contract.

## 2. Translate

### State and data
- Angular signals/stores (`signal()`, `computed()`, `*.store.ts`, `httpResource`) → TanStack Query
  hooks (`use*.ts` in `src/features/<feature>/` or, when several features use them,
  `src/core/<domain>/`) for server state; Zustand (`src/core/auth/useAuthStore.ts`) for client
  state, read with per-field selectors.
- Query keys come from `src/query/queryKeys.ts`; mutations invalidate the affected keys
  (`invalidateBookingQueries`, `updateCachedBooking`) instead of calling `refetch()`.
- Every `queryFn` forwards TanStack's `signal` to the API call (`RequestOptions`).
- API calls validate with `@taskflow/schemas` through `src/api/contracts.ts`; types from
  `src/types/api.ts`. Public endpoints are listed in `src/api/publicEndpoints.ts`.
- Rules come from `@taskflow/domain` (opening days, booking window, cancellability, calendar
  ranges, reschedule slots, time helpers via `src/utils/time-utils.ts`). Use them; never copy a
  rule's body into the app. Shop values from `useShopInfo`, never hard-coded.

### Templates and components
- `@if (cond)` → `{cond ? <View>…</View> : null}`; `@for` → `items.map(…)` inside the parent
  `ScrollView`, or `FlatList` for a long, independently scrolling list (never a non-scrolling
  `FlatList` inside a `ScrollView`).
- `appButton` / `<button>` → `Button` (`src/components/common/Button.tsx`); `<input>` → `Input`;
  `app-alert` → `ErrorMessage`; `app-empty-state` → `EmptyState`; loading → `LoadingIndicator`;
  modals → `Modal`. Timed success/error banners → `useFlashMessage`.
- Web icons (`core/ui/icons/<name>`) → the per-set `@expo/vector-icons/Ionicons` import.
- A large screen is a thin composition of section/step components, each with its own `StyleSheet`.
- Follow the Rules of React (the React Compiler bails out silently; `reactCompiler.test.ts`).

### Theme
- Colours from `src/theme/colors.ts` (`colors`, `semantic`, `withAlpha`), which reads the shared
  `@taskflow/theme` tokens the web app also uses. No hex or `rgba(…)` literals.

### Copy and behaviour
- Keep the web app's wording, validation messages, step order and error handling (server `detail`
  via `apiErrorMessage`/`getApiErrorMessage`) unless the platform requires otherwise.
- Mobile-only concerns stay mobile-only: SecureStore sessions, native sharing (`.ics` via
  `expo-sharing`), offline handling (`onlineManager`), TLS pinning. A user-visible difference that
  is not platform-driven is a parity gap: raise it upstream.

## 3. Map, test, verify

- Add or update the entry in `src/component-map.json` (both sides) when files are added or moved.
- Add or update Jest suites under `__tests__/` (React Native Testing Library, MSW handlers in
  `test/mocks/handlers.ts`).
- Run:

```bash
npm run lint:all
npm test
npm run upstream:check
```
