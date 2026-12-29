import { expect, test } from '@playwright/test';

/**
 * Where the booking flow sits on the page and how its date and time pickers behave. The wizard
 * used to start about 2,600 px down a phone, below a full copy of the menu, and listed every slot
 * of a day, taken or not.
 */

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the wizard is within a screen and a half, and the Book bar leads to it', async ({
    page,
  }) => {
    await page.goto('/');
    const wizard = page.locator('#booking');
    await expect(wizard.getByRole('heading', { name: /Booking Assistant/ })).toBeVisible();

    const top = await wizard.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    expect(top).toBeLessThan(844 * 1.5);

    const bar = page.getByRole('link', { name: 'Book an appointment' });
    await expect(bar).toBeVisible();
    // Fixed to the bottom of the screen.
    const box = await bar.boundingBox();
    expect(box!.y + box!.height).toBeGreaterThan(844 - 24);

    await bar.click();
    await expect(page.getByRole('link', { name: 'Book an appointment' })).toBeHidden();
    await expect(wizard.getByRole('heading', { name: /Booking Assistant/ })).toBeInViewport();

    // Back at the top, the bar is back.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expect(page.getByRole('link', { name: 'Book an appointment' })).toBeVisible();
  });

  test('the lookbook is a swipeable strip, not four stacked cards', async ({ page }) => {
    await page.goto('/');
    const strip = page.locator('app-lookbook button').first().locator('..');
    await expect(strip).toBeVisible();
    const scrollable = await strip.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(scrollable).toBe(true);
  });

  test('booking recovery keeps the code and actions on screen with a long email', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 780 });
    await page.route('**/api/v1/appointments', (route) => route.fulfill({ status: 428 }));
    await page.route('**/api/v1/appointments', (route) => route.abort(), { times: 1 });
    await page.goto('/');

    await page.getByRole('button', { name: /Midnight Skin Fade/ }).click();
    const next = page.getByRole('button', { name: 'Next →' });
    await next.click();
    await page.locator('.date-chip-btn').last().click();
    await page.locator('.time-slots-grid .slot-picker-btn:enabled').first().click();
    await next.click();
    await page.locator('#customerName').fill('Recovery Test');
    await page
      .locator('#customerEmail')
      .fill('firefox.visual.inspection+longbookingemailaddress20261229@inspection-example.test');
    await page.locator('#customerPhone').fill('555-0199');
    await page.getByRole('button', { name: 'Confirm & Request Booking' }).click();

    const recovery = page.locator('.unconfirmed-booking');
    const retry = recovery.getByRole('button', { name: 'Try again', exact: true });
    await retry.click();
    const code = recovery.getByRole('textbox', { name: /Booking code sent to/ });
    const resend = recovery.getByRole('button', { name: 'Resend booking code' });
    await expect(code).toBeVisible();
    await expect(resend).toBeEnabled();
    const bounds = (await recovery.boundingBox())!;
    for (const control of [code, retry, resend]) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
});

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a sticky summary follows the choices, and there is no Book bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Book an appointment' })).toBeHidden();

    const summary = page.locator('aside .booking-summary-card');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('Scheduled: Pick a day');

    await page.click('.services-list .card:has-text("Classic Haircut")');
    await expect(summary).toContainText('Classic Haircut');
    await expect(summary).toContainText('$25.00');

    // Sticky: it stays in view while the page scrolls past the wizard's top.
    await summary.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 300));
    await expect(summary).toBeInViewport();
  });
});

test.describe('date and time pickers', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('page through the booking window; slots are free ones grouped by part of the day', async ({
    page,
  }) => {
    await page.goto('/');
    await page.click('.services-list .card:has-text("Classic Haircut")');
    await page.click('.wizard-footer-controls .btn-submit');
    await page.click('.card:has-text("Alex the Barber")');
    await page.click('.wizard-footer-controls .btn-submit');

    const chips = page.locator('.date-chip-btn');
    const earlier = page.getByRole('button', { name: 'Earlier days' });
    const later = page.getByRole('button', { name: 'Later days' });
    await expect(chips.first()).toBeVisible();
    await expect(earlier).toBeDisabled();

    const firstPage = await chips.first().textContent();
    await later.click();
    await expect(chips.first()).not.toHaveText(firstPage!);
    await expect(earlier).toBeEnabled();
    await expect(chips).toHaveCount(7);

    // A day a week or more ahead has its slots in groups, nothing struck out.
    await chips.first().click();
    const groups = page.locator('[id^="slot-group-"]');
    await expect(groups.first()).toBeVisible();
    const headings = await groups.allTextContents();
    expect(headings.map((h) => h.trim())).toEqual(expect.arrayContaining(['Morning', 'Afternoon']));
    await expect(page.getByText('Taken')).toHaveCount(0);
    await expect(page.getByText('Passed')).toHaveCount(0);
    await expect(page.locator('.time-slots-grid .slot-picker-btn').first()).toBeEnabled();
  });
});
