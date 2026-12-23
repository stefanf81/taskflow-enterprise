# 🎨 TaskFlow Enterprise Frontend — Developer Guide

Welcome to the **TaskFlow Enterprise Frontend**! This client application is engineered with **Angular 22** utilizing the state-of-the-art **Angular Signals** architecture for Zone-free, lightweight, and modern state management.

The UI is custom-styled with **Tailwind CSS v4** in a premium enterprise **gold & obsidian** design system defined by `shared/theme/tokens.json` (`@taskflow/theme`, shared with the mobile app).

---

## 🛠️ 1. Styling & Design System (Tailwind CSS v4)

This project uses **Tailwind CSS v4** (`^4.3.3`) natively within Angular 22's modern esbuild-based application compiler (`@angular/build:application`).

### Key Architecture Configuration Blocks:

1.  **PostCSS Settings (`.postcssrc.json`):** Instead of a legacy `tailwind.config.js`, Angular's native compiler processes PostCSS directly in the frontend root via this JSON settings block:
    ```json
    {
      "plugins": {
        "@tailwindcss/postcss": {}
      }
    }
    ```
2.  **Theme tokens (`shared/theme/tokens.json` → `src/theme/tokens.generated.css`):** `npm run theme:build` turns the JSON's `semantic` colours, `radius`, `shadow` and `font` into a Tailwind `@theme` block that `src/styles.css` imports, and fails when a text colour drops below WCAG AA on the dark surfaces (`scripts/theme-contrast.mjs`). The semantic names are what templates and CSS use:

    ```css
    @theme {
      --color-page: #000000; /* bg-page */
      --color-surface: #09090b; /* cards, inputs */
      --color-fg: #f4f4f5; /* text-fg */
      --color-accent: #c5a059; /* text-accent, bg-accent/10, border-accent */
      --color-accent-tint: #1a1610; /* selected cards and slots */
      --color-danger: #f87171;
      /* … plus radius, shadow (shadow-ring, shadow-raised, shadow-glow) and font-sans */
    }
    ```

    The shared component classes (`.btn`, `.card`, `.form-control`, `.modal-card`, the wizard's slot pickers) live in `src/app/app.css` inside `@layer components`, so a utility on the same element overrides them.

3.  **Strict Content Security Policy (CSP) Inlining Optimization (`angular.json`):** Our hardened unprivileged production Nginx container implements a strict Content Security Policy (`script-src 'self'` plus the sha384 hashes of the inline scripts the `frontend/Dockerfile` inventory pins). Angular's critical CSS inlining loads the full stylesheet as `media="print"` and switches it on with inline script: an `onload` attribute before Angular 22, and in Angular 22 (Beasties `media-script`) an inline `<script>` appended to `<body>` plus a `data-beasties-media` attribute. The CSP blocks both, which leaves the page unstyled. On the client-rendered shell (`index.csr.html`, body only `<app-root>`) it would not help either: the "critical" CSS is 10 kB of theme variables and preflight, and nothing paints before the JavaScript runs. The prerendered guest landing (`index.html`) does paint before the JavaScript, so inlining could shorten its first paint, but only after the Beasties script is added to the hashed inline-script inventory and the gain is measured. Style inlining therefore stays disabled in `angular.json`, and CI checks both shells for the loader:
    ```json
    "optimization": {
      "styles": {
        "inlineCritical": false
      }
    }
    ```

---

## 🔁 2. Platform-local Contract Linkage

The frontend owns its contract files under `src/`:

- **API Types (`src/app/types/api.ts`)**: Re-exports the types generated once into `shared/schemas/src/generated/api-types.ts` from the reviewed root-level `api/openapi.json` baseline. Do not edit manually; use the workspace contract commands.
- **Pure Time Utilities (`src/app/core/time-utils.ts`)**: Owns pure time formatting and date validation functions.
- **Design Tokens (`shared/theme/tokens.json`, shared with mobile)**: The palette and the semantic colours, radii, shadows and font that `npm run theme:build` generates into `src/theme/tokens.generated.css`.

---

## 🚀 3. Local Development & Setup

### API Contract Workflow

From the repository root, run `npm run sync:api-types` after the reviewed OpenAPI baseline changes. Use `npm run sync:api-types:check` to confirm this generated file is current. Backend API changes require `npm run api:spec:update` against a running local backend before regenerating types.

### Prerequisites

Make sure you have **Node.js 26.15.0** and **npm 12.2.3** installed. The
repository pins these versions through `.nvmrc` and
`frontend/package.json`.

### Setup and Start

To download dependencies and launch the local Angular development server on **`http://localhost:4200`**:

```bash
# From the repository root: one install for all workspaces (frontend, shared/*)
npm ci

# Or only the web app and the shared schemas
npm ci --workspace frontend --workspace shared/schemas

# Start the dev server
cd frontend
npm start
```

The shared package is an npm workspace (`@taskflow/schemas`, linked into `node_modules`) and
the lockfile lives at the repository root. The Angular
application proxies API requests to `http://localhost:8080`, so start the
backend separately with `./gradlew bootRun` or start the full Docker stack.
The dev server bundles `@taskflow/schemas` with the app instead of prebundling it
(`prebundle.exclude` in `angular.json`): the package ships TypeScript sources, and
Vite's dependency optimizer could not resolve their extensionless imports, which
crashed `ng serve` on the first page load.

For a production nginx image, build the assets with `npm run build:release` in `frontend/`
before running Docker. This is the command used by `scripts/start-docker.sh` and CI; it adds the
guest landing page's booking-wizard prefetch hint using the generated chunk name.

Install the browser required for frontend E2E tests once per machine:

```bash
cd frontend
npx playwright install chromium
# Linux workstations may use: npx playwright install --with-deps chromium
```

---

## 🧪 4. Quality Gates, Testing, & Formatting

We implement strict quality gates to guarantee compile-time and runtime compliance:

### A. Code Formatting (Prettier)

Our code formatter is configured with strict rules (100-character line width, single quotes, trailing commas).

- **Check code formatting:**
  ```bash
  npx prettier --check 'src/**/*.ts' 'src/**/*.html'
  ```
- **Automatically fix formatting:**
  ```bash
  npx prettier --write 'src/**/*.ts' 'src/**/*.html'
  ```

`npm run lint`, `npm run format` and `npm run format:check` keep their caches in
`node_modules/.cache/` (ESLint and Prettier results by file content, `tsc` incremental
build info), so a repeated run only re-checks what changed (lint ~10 s → ~5 s, format
check ~5 s → ~0.7 s). No rule needs type information, so a cached ESLint result cannot go
stale through another file; delete the directory to start cold.

### B. Unit Tests (Vitest)

Unit testing is executed via **Vitest** rather than heavy legacy Karma/Jasmine engines, allowing tests to run in milliseconds.

- **Run unit tests once:**
  ```bash
  npm test
  ```

### C. End-to-End Tests (Playwright)

Full-stack E2E testing is powered by **Playwright**.

- **Run Playwright E2E tests against an already running backend:**

  ```bash
  npm run e2e
  ```

  _Note: From the repository root, start the backend with `./gradlew bootRun` or `npm run docker:start` before initiating `npm run e2e`._

- **Run Playwright E2E tests with automated Docker lifecycle:**
  ```bash
  npm run e2e:docker
  ```
  _Note: Automatically starts the full-stack Docker environment via `scripts/start-docker.sh --e2e` and registers an exit hook (`scripts/stop-docker.sh`) to tear down containers upon completion._

---

## 🏗️ 5. Production Asset Bundling

To compile and bundle the application into optimized, production-ready static assets:

```bash
npm run build
```

The resulting assets are generated in the `dist/` directory. These assets are then copied into our lightweight, unprivileged **Nginx web server container** (running on port `8080` to adhere to unprivileged port binding rules).

The build also **prerenders the guest landing** (`outputMode: "static"`, `src/main.server.ts`, `app.routes.server.ts`): `index.html` is the landing page's HTML, hydrated by the bundle, and `index.csr.html` is the client-rendered shell for every other route. Nothing calls the backend at build time: the public stores stay idle on the server (the empty lists the browser also shows while loading), the session bootstrap and CSRF fetch run only in the browser, and `PrerenderBackend` fails anything that slips through without a connection. The lookbook and FAQ blocks use `@defer (prefetch on idle; hydrate on interaction)` and the post-booking block `@defer (… hydrate on idle)` (incremental hydration, which includes event replay), so they are part of the prerendered HTML; the lookbook's intro text is the LCP element. nginx serves `index.html` for `/` only to browsers without an `access_token` cookie (a signed-in user would otherwise see the guest page until the redirect) and `index.csr.html` for everything else, both `no-cache`. The frontend Dockerfile hashes every inline script of both pages (import map, event-replay contract and bootstrap) into the CSP and fails the image build if that inventory changes; `e2e/csp.spec.ts` re-hashes the served pages. Measured on slow 4G with 4× CPU throttling (median of 9, nginx 1.30.4): FCP 2,126 → 995 ms, LCP 2,440 → 1,644 ms (the hero text swapping to Inter), CLS 0; on a fast connection FCP 1,095 → 580 ms, LCP 1,340 → 580 ms. The hydration runtime costs +29 kB raw / +8.7 kB transfer of initial JavaScript.

Fonts and images that the stylesheets need (Inter, the background) live in `src/assets/` and are referenced with relative `url()`s, so the build emits them content-hashed into `media/` and nginx caches them `immutable` like the bundles; `public/` keeps only files whose names are fixed (favicon, robots.txt, sitemap). There is no font preload: it cannot name the hashed file, and it changed neither FCP nor LCP (BENCHMARKS.md §59, §66).

**Client telemetry** (Web Vitals and uncaught errors, `core/telemetry/`) is off in every build unless the sample rate is set at build time: `npx ng build --define TASKFLOW_TELEMETRY_SAMPLE_RATE=0.1` reports from 10% of page loads (any value outside (0, 1] keeps it off; `angular.json` defines it as 0). Mobile's switch is `EXPO_PUBLIC_TELEMETRY_SAMPLE_RATE`.

Since Angular 22.3 the build's chunk optimizer folds every module the initial page loads into `main.js` (BENCHMARKS.md §83/§91). The current measured baseline is **444.8 kB raw / 117.2 kB estimated transfer** (`main` 399.7 kB + `styles` 45.0 kB); the `initial` budget is 450/470 kB and the per-file `any` budget is 420/450 kB (see `docs/agents/frontend.md` for the size history).

---

## 📁 6. Key Architecture Conventions

- **Signals-Only State:** Component state, inputs, and outputs use native Angular Signals (`signal()`, `computed()`, `input()`, `model()`) instead of raw RxJS streams where applicable, eliminating Zone.js change-detection overhead.
- **Stateless JWT Cookie Authentication:** Auth state is managed via HttpOnly JWT cookies set by the backend. Role identity is restored into an in-memory Signal (`AuthState`) via `GET /api/v1/auth/me`.
- **Lazy-loaded Routes:** Feature dashboards (`/admin`, `/customer`) and the customer booking route (`/customer/book`) use lazy-loaded standalone components via `loadComponent()`, keeping the initial bundle small. The guest landing page (`''`) is eager (it is what every first visit renders, so lazy-loading the route only added a round trip). The booking wizard it embeds is **prerendered but deferred** — `@defer (on idle; hydrate on idle)` — so its booking code and Signal Forms (~105 kB raw) are fetched on idle instead of riding in `main.js` (§63). Hydration is `on idle` and must stay that way: `hydrate on interaction` only fires on a click inside the wizard, but the lookbook drives it from outside, its service list has to render before anyone touches it, and the guest page's shared `.alert-error`/`.alert-success` banners live in its template — four `appointment-flow` e2e tests catch the difference. Because a static import would pull Signal Forms back into the eager bundle, `landing-page.ts` must not import `BookingStore`: the lookbook hand-off goes through `LookbookSelectionBus`, a signal the store reads when it is constructed. Its login/register modals are deferred, and the booking receipt modal is prefetched from the contact step — while the visitor fills in details — not on idle (§91). No global route preloading strategy is configured: opening the login modal prefetches the two dashboard chunks (`DashboardPrefetch`, `dashboard-loaders.ts`, shared with the routes), so the navigation after a login does not wait for its chunk. Change detection needs no provider: Angular 22 bootstraps zoneless and components default to OnPush. Browser targets are Angular's default (Baseline widely available, including iOS/Safari 17 and 18): a narrower `.browserslistrc` produced byte-identical JavaScript. The initial budget is 450 kB (warning) / 470 kB (error) in `angular.json` (550/600 kB before §63, 470/500 kB before §65; lowered so re-importing `BookingStore` from the landing page fails the build, and an ESLint `no-restricted-imports` rule on `features/landing/**` rejects that import directly); the shared schemas use `zod/mini` to stay inside it (ADR-019). View transitions and in-memory scroll restoration are enabled via Angular's `withViewTransitions({ skipInitialTransition: true })` (no cross-fade on page load) and `withInMemoryScrolling()`.
