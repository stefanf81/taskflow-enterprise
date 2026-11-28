# TaskFlow Mobile Application

A cross-platform mobile application for TaskFlow built with **React Native**, **Expo**, and **TypeScript**. Runs natively on **Android** (phones & tablets) and **iOS** (iPhone & iPad).

> **Source of truth: [stefanf81/taskflow-enterprise](https://github.com/stefanf81/taskflow-enterprise).**
> The Spring Boot backend and the Angular web app there define the API, the booking rules and the
> features. This repository consumes them: `api/openapi.json` and `shared/` (`@taskflow/schemas`,
> `@taskflow/domain`, `@taskflow/theme`) are byte-identical copies of upstream at the commit pinned
> in [`upstream.json`](upstream.json), refreshed with `npm run upstream:sync` and verified by
> `npm run upstream:check` (CI: `upstream-sync.yml`). Never edit them here: change the contract
> upstream first, then sync and port. Features are ported from the web app
> ([`docs/agents/contracts.md`](docs/agents/contracts.md), the `port-from-web` skill).

## Target Architecture

```
React Native + Expo Mobile Application
              │
        TanStack Query
              │
            Axios
              │
          REST API
              │
      Spring Boot Backend
              │
           Database
```

---

## 🔁 Platform-local Contract Linkage

The mobile app owns its platform-local contract directory under `src/`:

* **API Types (`src/types/api.ts`)**: Re-exports the types upstream generates into the vendored `shared/schemas/src/generated/api-types.ts` from its reviewed `api/openapi.json` baseline. They change only through `npm run upstream:sync`.
* **Design System (`src/theme/colors.ts`)**: Reads the shared design tokens (`palette`, `semantic`, `withAlpha`) from the vendored `@taskflow/theme` (`shared/theme/tokens.json`).
* **Pure Time Utilities (`src/utils/time-utils.ts`)**: Owns pure 12h/24h time formatting and `isOverdue` calculations.

---

## Backend Connectivity & Security Model

The mobile app connects to the Spring Boot REST API (`taskflow-backend`).

### Local Development Setup (`.env`)

Create the environment file before starting Metro:

```bash
cp .env.example .env
```

Set the URL appropriate for the target platform below. The backend must be
running separately; see `development-set.md` for the complete first-time
installation and native build setup.

* **iOS Simulator**: `http://localhost:4200`
* **Android Emulator**: `http://10.0.2.2:4200` (or leave `EXPO_PUBLIC_API_URL` empty for auto-detection)
* **Physical Device**: `http://<YOUR_MAC_LAN_IP>:4200`

### Production Connection
To connect local simulators, emulators, or production builds to a live production backend:
```bash
# Override API URL directly when starting Metro
EXPO_PUBLIC_API_URL=https://api.yourdomain.com npx expo start -c
```
Production environments enforce TLS/HTTPS encryption, hardware token encryption in **iOS Keychain** / **Android Keystore** via `expo-secure-store`, and Redis IP rate-limiting.

### SSL Certificate Pinning (Production)

Preview and production builds use platform-native SPKI public-key pinning
(`plugins/withTaskflowTlsPinning.js`). The Expo prebuild fails unless the API URL is
HTTPS, a current pin **and a backup pin** are configured, and (Android) the pin-set
has a valid expiration date.

```bash
# Current + backup SHA-256 SPKI hashes (Base64, without a sha256/ prefix).
TASKFLOW_API_SPKI_CA_PINS=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=,BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=
# Optional: Android pin-set expiration (YYYY-MM-DD, must be in the future).
# Default: build date + 365 days.
TASKFLOW_API_PIN_EXPIRY=2027-09-30
# Optional, iOS only: extra NSPinnedLeafIdentities. Leave unset unless you have a reason.
TASKFLOW_API_SPKI_LEAF_PINS=
```

Configuration:
- **Development**: Local HTTP remains available for simulators and emulators.
- **Preview and production (EAS)**: Set `TASKFLOW_TLS_POLICY=required` and configure `TASKFLOW_API_SPKI_CA_PINS` in the selected EAS environment.
- **Enforcement**: the plugin writes the Android `network_security_config` (`<pin-set expiration="...">`) and the iOS `NSPinnedDomains` entry (`NSPinnedCAIdentities`) during prebuild; Axios traffic is pinned by the platform networking stack.
- **Plugin order does not matter**: a finalized config-plugin step re-checks the final `AndroidManifest.xml` and forces `android:networkSecurityConfig` to the pinned config (so `expo-detox-config-plugin`'s cleartext localhost config can never win in a pinned build). It fails the build if `android:usesCleartextTraffic="true"` is set by another plugin or the pinned XML was altered.

**Which key to pin (do not pin only the leaf).** A pin on the server's *leaf*
key stops matching the moment the certificate is renewed with a new key
(Let's Encrypt-style 60-90 day rotation does exactly that), and every installed
app then refuses to connect until users update. Instead:

1. Pin the SPKI hash of an **intermediate or root CA whose renewal chain you
   control** (the CA that will keep issuing your certificates), as the current pin.
2. Add a **pre-generated backup pin** - the SPKI hash of a different CA/intermediate
   (or a next key you already hold offline) that you can switch to if the current
   one has to be replaced. The plugin refuses a single pin.
3. Use the **same pins on both platforms**. Android's `<pin-set>` accepts the
   connection when *any* certificate in the validated chain matches a pin; iOS
   `NSPinnedCAIdentities` is also matched against the CA certificates in the chain,
   so a CA SPKI hash works unchanged in both. Therefore `TASKFLOW_API_SPKI_CA_PINS`
   feeds both Android `<pin>` entries and iOS `NSPinnedCAIdentities`.
4. `TASKFLOW_API_SPKI_LEAF_PINS` is optional and iOS-only (`NSPinnedLeafIdentities`).
   Do not use it as your only pin.

> **Migration note:** earlier versions read `TASKFLOW_API_SPKI_PINS` and applied it
> as iOS *leaf* identities. That variable is now rejected (the prebuild fails while it
> is set) so an old leaf value cannot silently land in `NSPinnedCAIdentities`, where it
> would never match and iOS would refuse every connection. Put CA/intermediate hashes in
> `TASKFLOW_API_SPKI_CA_PINS`, move leaf hashes you still want to
> `TASKFLOW_API_SPKI_LEAF_PINS`, and unset `TASKFLOW_API_SPKI_PINS`.

**Expiry is the safe failure mode (Android).** Pins stop being enforced after the
`expiration` date and Android falls back to ordinary certificate validation instead
of bricking the app. Ship a new build with fresh pins (and a later expiry) well
before then. iOS ATS pinning has no expiry attribute, which is another reason to pin
CA keys on iOS rather than leaf keys. `app.json` sets `updates.enabled: false`, so
there is no OTA path to rotate pins: a pin change always needs a store release.

Not verified in this repository: pinning behaviour on real Android/iOS devices
(requires native builds); the unit tests (`npm run test:security`) assert the
generated `network_security_config.xml`, the `Info.plist` entries and the merged
`AndroidManifest.xml` for both plugin orders.

To obtain an SPKI hash (works for a leaf, intermediate or root certificate PEM):
```bash
# From a live server's leaf certificate:
openssl s_client -connect api.example.com:443 </dev/null 2>/dev/null \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl base64 -A

# From a CA/intermediate certificate file:
openssl x509 -in intermediate.pem -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl base64 -A
```

---

## Directory Structure

```
./
├── api/openapi.json         # Vendored upstream API contract (read-only, see upstream.json)
├── assets/                  # App icons, splash screens
├── e2e/                     # Detox E2E test suite (booking.e2e.test.ts, jest.config.js, README.md)
├── metro/                   # Metro resolver rules (zod locales)
├── plugins/                 # Expo config plugins (withTaskflowTlsPinning.js — native SSL/TLS cert pinning)
├── src/
│   ├── api/                 # Transport only: client.ts (Axios), contracts.ts (zod at the boundary), publicEndpoints.ts
│   ├── components/common/   # Shared UI kit: Button, Card, Input, Modal, Badge, ErrorState, …, useFlashMessage
│   ├── core/                # API call + hook (or store) shared by several features
│   │   ├── appointments/    # appointments.ts, useAppointments.ts
│   │   ├── auth/            # auth.ts, useAuthStore.ts (Zustand)
│   │   ├── barbers/         # barbers.ts, useBarbers.ts
│   │   └── catalog/         # catalog.ts, useCatalog.ts
│   ├── features/            # One folder per feature: its screens, modals, hooks and API calls
│   │   ├── admin/           # AdminDashboard/Catalog/Schedules/Notifications screens, useNotifications
│   │   ├── auth/            # LoginScreen, RegisterScreen
│   │   ├── booking/         # BookingScreen = useBookingWizard + bookingWizard.ts (pure rules) + BookingHeader,
│   │   │                    #   ServiceStep, StylistStep, DateTimeStep, ContactStep, StepNavigation;
│   │   │                    #   TimeSlotPicker, ReceiptModal, StylistCard, idempotency.ts, useNow, useShopTimeZone
│   │   ├── customer/        # CustomerPortalScreen, useCustomer
│   │   └── landing/         # HomeScreen = AnnouncementBar, HomeHeader, HeroSection, GroomingMenu, ShopInfo,
│   │                        #   MasterStylists, FaqSection (HomeSection titles them); CatalogScreen, LookbookScreen,
│   │                        #   LookbookGallery, PublicActionsScreen, PublicCancel/ReviewModal, useReviews
│   ├── navigation/          # React Navigation navigators (Guest, Customer, Admin tabs inside the Root stack)
│   ├── query/               # TanStack Query client (queryClient.ts) and shared booking query keys (queryKeys.ts)
│   ├── theme/               # Gold & Obsidian palette, tokens, and colors
│   ├── types/               # Generated API types (api.ts) and navigation param lists
│   ├── utils/               # Secure storage (expo-secure-store), time utilities, error and session helpers
│   └── component-map.json   # Upstream web ↔ mobile file mapping (checked by `npm run check:component-map`)
├── __tests__/               # Jest & React Native Testing Library suites
├── test/                    # Jest setup and mocks; test/security holds the node:test suites (npm run test:security)
├── scripts/                 # sync-upstream.mjs, start-backend.sh, dependency-tree and component-map checks
├── shared/                  # Vendored upstream packages @taskflow/{domain,schemas,theme} (read-only)
├── vendor/                  # Vendored security-patch tarballs (see vendor/README.md)
├── .detoxrc.js              # Detox dual-platform E2E configuration (Android APK & iOS App)
├── App.tsx                  # Application entry point
├── app.json                 # Expo configuration
├── eas.json                 # EAS Build configuration (Android APK/AAB, iOS IPA)
├── metro.config.js          # Metro config (zod locales, CommonJS react-hook-form)
├── upstream.json            # Pinned upstream commit, vendored paths and E2E backend image
└── package.json
```

## Testing Architecture & Quality Assurance

TaskFlow Mobile enforces a dual-layered testing strategy combining Unit/Component tests with End-to-End (E2E) automation:

### 1. Unit & Component Tests (Jest + RNTL)
* **Coverage:** 58 unit & component test suites (**100% PASS**).
* **Thresholds:** Enforced in `jest.config.js` (**>70%** across branches, functions, lines, and statements).
* **Stack:** `jest-expo` + `@testing-library/react-native` v14 + `test-renderer`.

### 2. End-to-End (E2E) Native Tests (Detox v20)
* **Scope:** Real native execution of Guest Booking Wizard and Guest Login flows (**9/9 PASSING**).
* **Binary Strategy:** Standalone Release builds with embedded JS bytecode bundles, eliminating Metro dev server dependency and touch-intercepting dev overlays during test runs.
* **Dual-Platform:** Tested on Android Emulator (`Pixel_6_API_35`) and iOS Simulator (`iPhone 17 Pro`).
* **Details:** See [`e2e/README.md`](e2e/README.md) for full architecture, device profiles, running commands, and scrolling/matching gotchas.

### 3. Runtime Performance Baseline

Expo SDK 58 uses React Native 0.88.0 with the New Architecture and Hermes V1 enabled by default. A production Android Metro export (`npx expo export --platform android`) generates a Hermes bytecode bundle (`.hbc`) of 3,148,226 bytes from 1,063 modules (2026-10-20, with `expo-network`; 3,413,899 bytes / 1,123 modules before zod's locales were dropped), or 3,033,110 bytes with tree shaking (see below). Release builds run R8 (`android.enableMinifyInReleaseBuilds=true`, the SDK 58 template default).

Performance settings (BENCHMARKS.md §58):

- **React Compiler** is on (`app.json` `experiments.reactCompiler: true`; the Babel plugin ships with `babel-preset-expo`). It memoises components and hooks automatically, so new code should not add `useMemo`/`useCallback` only for render performance. The Jest suite passes with the compiler forced on.
- **Icons:** import one icon set per file (`import Ionicons from '@expo/vector-icons/Ionicons'`), never the `@expo/vector-icons` barrel: the barrel bundled every set's font (bundled assets 4.08 → 0.40 MB, Hermes bytecode 3.73 → 3.41 MB).
- **Zustand selectors** that return several fields use `useShallow`, so a store update re-renders only the screens whose fields changed.
- **Splash screen:** `RootNavigator` calls `SplashScreen.preventAutoHideAsync()` and hides it once `isBootstrapping` is false and the Ionicons font has loaded (or failed to), so the first frame is the real screen with its tab icons instead of a blank one.
- **zod locales:** zod's CommonJS barrels require all ~60 error-message locales for the unused `locales` export; Metro cannot tree-shake them, so they were 14% of the minified bundle. `metro/zodLocales.js` gives those barrels an empty namespace (Hermes bytecode −7.9%, 63 fewer modules evaluated at startup), and `jest.config.js` maps the same module so the tests run the shipped graph. Do not select a locale through `z.locales`/`config()`; import it from `zod/locales` if one is ever needed.
- **zod JSON Schema, compiler and memoizer:** the core and mini barrels also re-export `toJSONSchema`, `compile` and the memoizer (~185 KB of source) that nothing in the app calls. `metro/zodLocales.js` gives those requests an empty module too, from those two barrels only (zod's classic API keeps the real modules): Hermes bytecode 2,629,980 → 2,552,316 B (−2.95%, `expo export --platform android --source-maps`). Do not call `toJSONSchema` or `z.core.compile` from mobile code; `__tests__/zodLocales.test.ts` parses the shared schemas with the modules removed.
- **Release builds:** the `expo-build-properties` plugin sets `enableMinifyInReleaseBuilds` and `enableShrinkResourcesInReleaseBuilds` explicitly for Android, so R8 and resource shrinking no longer depend on template defaults. `gifEnabled`/`webpEnabled` are `false`: the app renders no GIF or WebP through React Native's `<Image>`, so Fresco's `animated-gif` and `webpsupport` native libraries (≈0.8 MB per ABI) are not packaged. Re-enable them (or use `expo-image`) before rendering such images.
- **Token reads:** the request interceptor reads the token and its expiry from secure storage in parallel (`Promise.all`); both cross the native bridge.
- **Connectivity:** `query/queryClient.ts` feeds `expo-network` into TanStack's `onlineManager` (React Native has no `online`/`offline` events), so coming back online refetches the stale and failed queries on screen (`refetchOnReconnect`). `networkMode: 'always'` keeps offline requests failing fast into the screens' error + retry state and never holds a mutation (a booking) until the network returns.
- **Hidden tabs:** `useNotifications` passes the tab's focus as `subscribed` as well as the polling switch, so the hidden outbox tab neither polls nor re-renders on cache updates; on refocus a list older than the 60 s `staleTime` is refetched.
- **Tree shaking (staged):** Expo's Metro tree shaking (`EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH=1` + `EXPO_UNSTABLE_TREE_SHAKING=1`, experimental in SDK 58) removes another 115 KB (−3.7%) of Hermes bytecode on Android and 117 KB on iOS. It is on for the Detox release builds (`.detoxrc.js`) and the EAS `preview` profile only; add the same two variables to the `production` profile in `eas.json` after a green Detox run on both platforms with a tree-shaken build. Debug builds and the CI native builds (Debug) do not bundle JavaScript, so they never exercise it.

`react-native-reanimated` and `react-native-worklets` are not installed, so Worklets bundle mode is not applicable and its documented memory overhead does not affect this app. The application does not use `PerformanceObserver`.

Android edge-to-edge is handled by the Expo/RN SDK defaults, and the primary screens use `SafeAreaView`. Final inset and frame-time validation remains a device/emulator test requirement for Android 15+.

---

## Dependency Management

Expo owns the compatible versions for native dependencies. Renovate excludes
only the explicitly named Expo, React, React Native, React Native Web, and
native test packages in `package.json`; it does not dynamically discover every
module supported by the installed Expo SDK. Add a native dependency with
`npx expo install <package>` rather than `npm install`.

When upgrading Expo SDK, first select the target `expo` version, then align its
compatibility set and diagnose the project:

```bash
npx expo install --fix
npx expo install --check
npx expo-doctor
```

Commit `package.json` and `package-lock.json` together. Renovate continues to
manage ordinary libraries such as Axios, Zod, Zustand, TanStack Query, and React
Hook Form. React Navigation and native test tooling remain review-only grouped
updates because they carry React Native peer-dependency constraints.

### Vendored Security Patches (braces, deepmerge, stream-json)

TaskFlow vendors backports of upstream security fixes until a usable npm fix is released:
1. **`braces@3.0.3` (CVE-2026-93687 / GHSA-vfj7-8cjw-p6xm):** Caps AST recursive parsing depth at `MAX_DEPTH = 100` to prevent call stack overflow crashes in Jest/micromatch.
2. **`deepmerge@4.3.1` (GHSA-gcqx-w48m-w2h4):** Defines a `__proto__` key as an own property instead of replacing the merged object's prototype (Expo config, Jest config). No fixed release exists.
3. **`stream-json@1.9.1` (GHSA-mjw6-4jj6-33hc, GHSA-528h-pc64-c93x):** Backports the 3.6.0 `__proto__` fix and the 3.5.0 filter depth cap for Detox and bunyamin, which cannot load the ESM-only 3.x line. GHSA-hqr4-qq8f-hg3x affects only the 3.x JSONC parser.

(`node-forge` CVE-2026-85393 / GHSA-86w9-cpqp-85rv is resolved by upstream `node-forge@1.4.2`, verified by `test/security/node-forge.test.cjs`.)

The patches are applied via npm `overrides` (in `package.json`) using local `.tgz` archives in `vendor/`. This preserves `lockfileVersion: 3` (ensuring Renovate compatibility) and requires no install-time script execution (`npm ci --ignore-scripts` compatible).

> For detailed patch diffs, tarball rebuild scripts, test suites, and upstream removal procedures, see **[`vendor/README.md`](vendor/README.md)**.

---

## Development & Testing Commands

For the complete local setup and release workflow, see [`development-set.md`](development-set.md).

```bash
# Start Metro bundler / Expo CLI
npm start

# Run on Android Emulator or connected device
npm run android

# Run on iOS Simulator or connected device
npm run ios

# Run Jest unit & component tests (with coverage enforce)
npm test

# Typecheck TypeScript (0 errors; incremental, warm runs ~1.4 s instead of ~4.5 s)
npm run lint

# --- End-to-End (E2E) Testing with Detox ---

# Build Standalone Release APK & Test APK for Android E2E
npm run e2e:build:android

# Run Detox E2E Tests on Android Emulator (100% PASS)
npm run e2e:test:android

# Build Standalone Release App for iOS Simulator E2E
npm run e2e:build

# Run Detox E2E Tests on iOS Simulator
npm run e2e:test
```

## EAS Build & Distribution

> **Before first EAS build:** `app.json` → `extra.eas.projectId` contains a
> placeholder UUID (`11111111-2222-...`). Replace it with the real project ID from
> `npm install --global eas-cli`, then `eas login && eas init` (or the
> EAS web dashboard).
> OTA updates (`eas update`) will fail with an invalid projectId.
> `npm run check:eas` fails while the placeholder is still present, and
> `npm run build:android` / `npm run build:ios` run it first.

```bash
# Build Android Development APK
eas build --platform android --profile development

# Build Android Production AAB (Google Play Store)
eas build --platform android --profile production

# Build iOS Simulator Development build
eas build --platform ios --profile development

# Build iOS Production IPA (App Store / TestFlight)
eas build --platform ios --profile production
```
