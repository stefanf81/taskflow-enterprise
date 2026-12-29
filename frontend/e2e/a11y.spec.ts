import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page, type Request } from '@playwright/test';

/**
 * Automated accessibility regression suite (axe-core, WCAG 2.x A/AA).
 *
 * Blocks the run on `serious` and `critical` violations — the severity levels
 * that map to real user blockers (missing accessible names, broken ARIA
 * references, focus traps, contrast failures on body text). `moderate`/`minor`
 * findings stay in the HTML report without gating the build.
 *
 * Rate-limit note: the backend meters every `/api/v1/auth/*` request
 * (csrf/me/login/register/logout) at 20/min per IP, and the whole E2E suite
 * shares one IP. The journeys therefore run inside a SINGLE page session so
 * the a11y gate costs 8 auth requests instead of ~11 (which previously starved
 * the functional suite and produced spurious 429s). The verification code
 * (issue #215) comes from the disposable SMTP inbox.
 *
 * Playwright's `bypassCSP` setting (see playwright.config.ts) is required so
 * the injected axe script can execute behind the production CSP.
 */
async function verificationCodeFor(request: APIRequestContext, email: string): Promise<string> {
  const inbox = 'http://127.0.0.1:8025';
  let messageId: string | undefined;
  // The backend's mail relay runs every 30 seconds. Search by the test's unique recipient
  // so concurrent tests and anything already in the disposable inbox cannot supply the code.
  await expect
    .poll(
      async () => {
        const search = await request.get(`${inbox}/api/v1/search`, {
          params: { query: `to:${email}` },
        });
        expect(search.ok(), 'Mailpit search should succeed').toBe(true);
        const { messages } = (await search.json()) as {
          messages: { ID: string; Subject: string; To: { Address: string }[] }[];
        };
        messageId = messages.find(
          (mail) =>
            mail.Subject === 'Your verification code' &&
            mail.To.some((recipient) => recipient.Address === email),
        )?.ID;
        return messageId !== undefined;
      },
      {
        timeout: 45_000,
        intervals: [1000, 2000],
        message: `verification email delivered to ${email}`,
      },
    )
    .toBe(true);

  const response = await request.get(`${inbox}/api/v1/message/${encodeURIComponent(messageId!)}`);
  expect(response.ok(), 'Mailpit should return the delivered verification email').toBe(true);
  const { Text } = (await response.json()) as { Text: string };
  const code = /Enter (\d{6}) to confirm/.exec(Text)?.[1];
  expect(code, `a verification code e-mailed to ${email}`).toBeDefined();
  return code!;
}

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const BLOCKING_IMPACTS = ['serious', 'critical'];
/**
 * Page-structure rules (axe best practices, mostly `moderate`) that block at any impact: without a
 * main landmark or with skipped heading levels, screen-reader users cannot jump to the content or
 * read the page's outline. `region` is not among them: the landing page's promo strip sits above
 * the navigation on purpose.
 */
const STRUCTURE_RULES = [
  'landmark-one-main',
  'landmark-banner-is-top-level',
  'landmark-no-duplicate-banner',
  'landmark-unique',
  'page-has-heading-one',
  'heading-order',
];

/**
 * Counts the page's requests still in flight, except the admin event stream (an SSE request that
 * stays open for the whole visit).
 */
function trackRequests(page: Page): () => number {
  const inFlight = new Set<Request>();
  const counted = (request: Request) => !request.url().includes('/api/v1/appointments/events');
  page.on('request', (request) => {
    if (counted(request)) inFlight.add(request);
  });
  page.on('requestfinished', (request) => inFlight.delete(request));
  page.on('requestfailed', (request) => inFlight.delete(request));
  return () => inFlight.size;
}

/**
 * Waits until the page has had no request in flight and no finite CSS animation or transition
 * running for a whole quiet window. Scanning earlier caught state changes half-way: when the
 * catalog arrives, the wizard's Next button turns enabled while still drawn at the disabled
 * opacity (0.5) and fades to 1 over the 200 ms `.btn` transition. Waiting for running animations
 * alone passed before that transition had started, and axe then flagged the half-faded, enabled
 * button for contrast (CI, intermittently; reproduced in 15 of 40 scans with the catalog held back
 * 200-300 ms, none with this wait).
 */
async function waitUntilSettled(page: Page, requestsInFlight: () => number): Promise<void> {
  const quietMs = 300;
  const deadline = Date.now() + 10_000;
  let quietSince = Date.now();
  while (Date.now() < deadline) {
    const busy =
      requestsInFlight() > 0 ||
      (await page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === 'running' &&
              animation.effect?.getComputedTiming().iterations !== Infinity,
          ),
      ));
    if (busy) quietSince = Date.now();
    else if (Date.now() - quietSince >= quietMs) return;
    await page.waitForTimeout(50);
  }
}

async function expectNoBlockingViolations(
  page: Page,
  label: string,
  requestsInFlight: () => number,
): Promise<void> {
  await waitUntilSettled(page, requestsInFlight);

  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const structure = await new AxeBuilder({ page }).withRules(STRUCTURE_RULES).analyze();
  const blocking = [
    ...results.violations.filter((violation) => BLOCKING_IMPACTS.includes(violation.impact ?? '')),
    ...structure.violations,
  ];
  const summary = blocking.map(
    (violation) =>
      `[${violation.impact}] ${violation.id}: ${violation.help} (${violation.nodes.length} node(s)) → ` +
      violation.nodes
        .slice(0, 5)
        .map((node) => node.target.join(' '))
        .join(', '),
  );
  expect(summary, `Blocking axe violations on ${label}`).toEqual([]);
}

test.describe('Accessibility (axe-core, WCAG 2.x AA)', () => {
  test('key user journeys have no blocking violations', async ({ page, request }) => {
    // Nine journeys with an axe scan each take ~25 s on a CI runner (24.6-25.5 s in PR 314's
    // runs; the next-longest test takes 8 s), so a slower runner crossed the default 30 s and
    // timed out in the last step. Triple the budget for this test alone.
    test.slow(true, 'nine journeys with an axe scan each (~25 s on CI)');
    const requestsInFlight = trackRequests(page);
    await page.goto('/');

    await test.step('landing page', async () => {
      await expect(page.locator('h1').first()).toBeVisible();
      await expectNoBlockingViolations(page, 'landing page', requestsInFlight);
    });

    await test.step('login modal', async () => {
      await page.getByRole('button', { name: /^sign in$/i }).click();
      await expect(page.locator('[role="dialog"]')).toBeVisible();
      await expectNoBlockingViolations(page, 'login modal', requestsInFlight);
      await page.click('.modal-close');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    });

    await test.step('admin dashboard', async () => {
      await page.getByRole('button', { name: /^sign in$/i }).click();
      await page.fill('#username', 'admin');
      await page.fill('#password', 'admin-password');
      await page.click('.modal-card button[type="submit"]');
      await expect(page.locator('h1').first()).toContainText('TaskFlow Owner Panel');
      await expectNoBlockingViolations(page, 'admin dashboard', requestsInFlight);
    });

    await test.step('every other admin section', async () => {
      const sections = page.getByRole('navigation', { name: 'Owner sections' });
      for (const [link, heading] of [
        ['Calendar', /bookings?$/],
        ['Service Catalog', /^Service Catalog$/],
        ['Schedules & Time-Off', /^Barber Schedules & Time-Off$/],
        ['Notification Outbox', /^Automated Notification Outbox$/],
      ] as const) {
        await sections.getByRole('link', { name: link }).click();
        await expect(sections.getByRole('link', { name: link })).toHaveAttribute(
          'aria-current',
          'page',
        );
        if (link === 'Calendar') {
          await expect(page.getByRole('table')).toBeVisible();
        } else {
          await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible();
        }
        await expectNoBlockingViolations(page, `admin ${link}`, requestsInFlight);
      }
    });

    await test.step('customer portal', async () => {
      await page.click('.btn-logout');
      await expect(page.locator('h1').first()).toContainText('Luxury Barber Scheduler');

      const email = `a11y-customer-${crypto.randomUUID()}@example.com`;
      const password = 'a11y-password-123';

      await page.getByRole('button', { name: /^sign in$/i }).click();
      await page.click('button:has-text("Need an account? Register")');
      await page.fill('#regName', 'A11y Tester');
      await page.fill('#regPhone', '+1-555-0100');
      await page.fill('#username', email);
      await page.fill('#password', password);
      await page.click('.modal-card button[type="submit"]');
      await expect(page.locator('.modal-card .alert-success')).toContainText(
        'Registration received!',
      );

      await page.fill('#username', email);
      await page.fill('#password', password);
      await page.click('.modal-card button[type="submit"]');
      await expect(page.locator('h1').first()).toContainText('My Appointments');
      // Issue #215: the bookings stay hidden until the e-mailed code is entered; the form is checked too.
      await expect(page.locator('#verification-code')).toBeVisible();
      await expectNoBlockingViolations(
        page,
        'customer portal (email verification)',
        requestsInFlight,
      );

      await page.fill('#verification-code', await verificationCodeFor(request, email));
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.locator('#verification-code')).toHaveCount(0);
      await expect(
        page.getByRole('heading', { name: 'Your appointments', exact: true }),
      ).toBeAttached();
      await expectNoBlockingViolations(page, 'customer portal', requestsInFlight);
    });

    await test.step('every booking wizard step and the receipt', async () => {
      await page.getByRole('link', { name: 'Book an appointment' }).first().click();
      await expect(page.locator('h1').first()).toContainText('Book an Appointment');
      const next = page.locator('.wizard-footer-controls .btn-submit');
      const step = page.locator('.wizard-step-node.active');

      await page.click('.services-list .card:has-text("Classic Haircut")');
      await expectNoBlockingViolations(page, 'wizard step 1 (service)', requestsInFlight);
      await next.click();
      await expect(step).toHaveText('2');
      await expectNoBlockingViolations(page, 'wizard step 2 (stylist)', requestsInFlight);

      await page.locator('app-stylist-card button', { hasText: 'Alex the Barber' }).click();
      await next.click();
      await expect(step).toHaveText('3');
      // The last day and its last free hour: the other suites book the first ones.
      await page.locator('.form-group .slot-picker-btn').last().click();
      const freeSlot = page.locator('.time-slots-grid .slot-picker-btn:enabled').last();
      await expect(freeSlot).toBeVisible();
      await freeSlot.click();
      await expectNoBlockingViolations(page, 'wizard step 3 (date and time)', requestsInFlight);
      await next.click();
      await expect(step).toHaveText('4');
      await expectNoBlockingViolations(page, 'wizard step 4 (contact)', requestsInFlight);
      // Only the e-mail (the account's sign-in name) is filled in for a signed-in customer.
      await page.fill('#customerName', 'A11y Tester');
      await page.fill('#customerPhone', '+1-555-0100');

      await page.click('button:has-text("Confirm & Request Booking")');
      await expect(page.locator('.modal-overlay')).toContainText('Reservation Requested!');
      await expectNoBlockingViolations(page, 'booking receipt', requestsInFlight);
      await page.locator('button', { hasText: 'Got It, Thanks!' }).click();
      // The button that opened the receipt is gone: the focus goes to the wizard, not the page top.
      await expect(page.getByRole('heading', { name: 'Booking Assistant' })).toBeFocused();
      await expect(page.locator('.modal-overlay')).toHaveCount(0);
    });

    await test.step('reschedule picker', async () => {
      await page.getByRole('link', { name: 'My Appointments' }).click();
      await expect(page.locator('h1').first()).toContainText('My Appointments');
      await page.getByRole('button', { name: 'Reschedule' }).first().click();
      await expect(page.getByRole('group', { name: 'Choose a new date and time' })).toBeVisible();
      await expectNoBlockingViolations(page, 'reschedule picker', requestsInFlight);
    });
  });
});
