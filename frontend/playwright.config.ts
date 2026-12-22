import { defineConfig, devices } from '@playwright/test';

/**
 * PLAYWRIGHT E2E CONFIGURATION
 *
 * Why this is used:
 * This configures Microsoft Playwright to execute end-to-end browser tests.
 * It includes a built-in 'webServer' block that automatically spins up your
 * Angular dev server (npm start) on port 4200 and waits for it to become healthy
 * before running the tests, completely automating the E2E lifecycle!
 */
export default defineConfig({
  testDir: './e2e',
  // The prod-profile backend meters /api/v1/auth/* per client IP, and every
  // worker shares one IP. Each E2E stack (CI e2e job, verify.sh, e2e:docker)
  // therefore raises APP_RATE_LIMIT_AUTH_MAX_REQUESTS_PER_MINUTE to 200: the
  // suite makes ~32 auth requests, well past production's 20/min. With that
  // headroom, tests run in parallel: the two ~10s journeys (booking, a11y) no
  // longer run back to back (BENCHMARKS.md §53: ~35s -> ~22s locally).
  // They raise the general API bucket too (APP_RATE_LIMIT_MAX_REQUESTS_PER_MINUTE,
  // 1000 instead of 100): every page load costs five public API requests, and the
  // suite outgrew 100 a minute (BENCHMARKS.md §70).
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  workers: 2,
  reporter: 'html',

  use: {
    // Must match the backend's CORS allowed origin (app.cors.allowed-origins).
    // Spring Security rejects state-changing requests whose Origin header isn't
    // in the allow-list with 403 "Invalid CORS request" — GETs slip through
    // (no Origin header on same-origin GET) but every POST/PUT fails. Using
    // `localhost` keeps the browser Origin aligned with the prod default
    // `http://localhost:4200`. docker-compose also whitelists 127.0.0.1.
    baseURL: 'http://localhost:4200',
    // CI retries a failed test twice, so it records a trace on the first retry only:
    // recording every attempt and discarding the passing ones made the suite 11-24% slower
    // (BENCHMARKS.md §99). Local runs have no retry to record, so they record every test
    // and keep the failed ones.
    trace: process.env['CI'] ? 'on-first-retry' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Playwright injects inline automation scripts into the page context.
    // When the frontend is served through the Docker nginx reverse proxy
    // (which sets a strict Content-Security-Policy: script-src 'self'),
    // those scripts are blocked and all page-interaction tests fail.
    // bypassCSP tells Chromium to ignore CSP headers during testing;
    // e2e/csp.spec.ts opts back in (`bypassCSP: false`) and verifies the
    // served policy and its script hashes, and DAST (`.github/workflows/dast.yml`)
    // scans the running stack.
    bypassCSP: true,
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  /* Use the Docker Nginx ingress when verify.sh has started the full stack. */
  webServer: process.env['E2E_DOCKER']
    ? undefined
    : {
        command: 'npm start',
        url: 'http://localhost:4200',
        reuseExistingServer: !process.env['CI'],
        timeout: 120_000, // 2 minutes timeout for slow startup
      },
});
