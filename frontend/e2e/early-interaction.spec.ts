import { expect, test } from '@playwright/test';

/**
 * The guest landing is prerendered, so its controls are on screen before main.js has run. On a
 * real network that window lasts a second or more, and a click made in it must not be lost:
 * Angular's event replay queues it and delivers it once the code has loaded.
 *
 * It was lost for the lookbook and the FAQ while their `@defer` blocks hydrated on idle
 * (BENCHMARKS.md §70): the production smoke test (k6/browser.js) clicked a lookbook card as soon
 * as it was visible and the wizard never left step 1. This suite did not notice, because the
 * bundle arrives within milliseconds of the HTML here. These tests hold the scripts back until
 * the click has been made.
 */
test.describe('Clicks made before the page has hydrated', () => {
  /**
   * Lets the held scripts through. Until a test calls it no script has run, so a click made
   * before it is certain to land on the server-rendered page (a fixed delay only made that
   * likely). `goto` cannot wait for DOMContentLoaded, which waits for the module scripts.
   */
  let releaseScripts: () => void;

  test.beforeEach(async ({ page }) => {
    const scriptsHeld = new Promise<void>((resolve) => (releaseScripts = resolve));
    await page.route('**/*.js', async (route) => {
      await scriptsHeld;
      await route.continue();
    });
    // The clicks are replayed once the app is stable, which waits for its first API answers. On a
    // real network those come after idle time: a block that hydrates on idle has then dropped its
    // replay hooks, and the click is lost. Here they would come at once, so they are held a while.
    await page.route('**/api/**', async (route) => {
      await scriptsHeld;
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
    await page.goto('/', { waitUntil: 'commit' });
  });

  test.afterEach(() => releaseScripts());

  test('a lookbook card still advances the wizard to the stylist step', async ({ page }) => {
    await page.locator('app-lookbook button:has-text("Executive Pompadour")').click();
    releaseScripts();

    await expect(page.locator('.wizard-step-node.active')).toHaveText('2');
    await expect(page.locator('.alert-success')).toContainText(
      'Lookbook Style selected: Classic Haircut',
    );
  });

  test('an FAQ question still expands', async ({ page }) => {
    const question = page.locator(
      'button:has-text("How early should I arrive for my appointment?")',
    );
    await question.click();
    releaseScripts();

    await expect(question).toHaveAttribute('aria-expanded', 'true');
    await expect(
      page.locator('p:has-text("We recommend arriving 5–10 minutes early.")'),
    ).toBeVisible();
  });
});
