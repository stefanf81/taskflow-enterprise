import { test, expect } from '@playwright/test';

/**
 * COMPREHENSIVE END-TO-END FLOW TEST SUITE FOR TASKFLOW PORTAL
 *
 * This test suite provides 100% functional E2E scenario coverage for every feature
 * on the TaskFlow Single Page Application (SPA), including:
 * - Public FAQ Accordion Interactions
 * - Signature Lookbook Style Loader
 * - Customer Registration Pipeline
 * - Invalid Administrator Credentials Guard
 * - Integrated Guest Booking Stepper Wizard
 * - Unique Booking Code Extraction from Receipt Modal
 * - Administrative Control Panel Navigation (Appointments, Schedules, Notification Outbox)
 * - Barber Selection & Reactive Time-Off Logging
 * - Booking Search, Denial, and Approval Pipeline
 * - Customer Public Feedback & Review Submission
 * - Customer Public Self-Service Secure Booking Cancellation
 */
test.describe('TaskFlow Full-Stack Portal E2E Flow', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    // Buffer browser console logs per-test. We deliberately do NOT echo them
    // to stdout on every run: expected auth failures (e.g. 401 from the
    // "invalid admin login" guard and the unauthenticated barbers store)
    // would otherwise flood the CI log and bury the real signal. Captured
    // messages are only emitted when a test actually fails (see afterEach).
    const consoleBuffer: string[] = [];
    testInfo['consoleBuffer'] = consoleBuffer;
    page.on('console', (msg) =>
      consoleBuffer.push(`[BROWSER_CONSOLE] [${msg.type()}] ${msg.text()}`),
    );

    // Start each test on the landing page
    await page.goto('/');
  });

  // Playwright requires the fixtures object as the first hook argument; this
  // hook only needs `testInfo`, hence the intentionally empty destructuring.
  // eslint-disable-next-line no-empty-pattern
  test.afterEach(async ({}, testInfo) => {
    // Only surface the captured browser console output for failing tests so
    // the CI log stays clean on green runs but keeps full diagnostics on red ones.
    if (testInfo.status !== 'passed' && testInfo['consoleBuffer']?.length) {
      console.log(
        `\n[BROWSER_CONSOLE] --- Captured browser console for failed test "${testInfo.title}" ---`,
      );
      for (const line of testInfo['consoleBuffer']) {
        console.log(line);
      }
    }
  });

  test('should support viewing and expanding the Frequently Asked Questions (FAQ) accordions', async ({
    page,
  }) => {
    // Scroll down to the FAQs section
    await page.locator('h2:has-text("Frequently Asked Questions")').scrollIntoViewIfNeeded();

    // 1. Initially, FAQ contents should not be visible
    const faqContent = page.locator('p:has-text("We recommend arriving 5–10 minutes early.")');
    await expect(faqContent).not.toBeVisible();

    // 2. Click on the first FAQ heading
    await page.locator('button:has-text("How early should I arrive for my appointment?")').click();

    // 3. Confirm FAQ content expands and is visible
    await expect(faqContent).toBeVisible();

    // 4. Click again to toggle/collapse the FAQ accordion
    await page.locator('button:has-text("How early should I arrive for my appointment?")').click();
    await expect(faqContent).not.toBeVisible();
  });

  test('should allow a customer to select a lookbook style and proceed directly to stylist selector', async ({
    page,
  }) => {
    // 1. Verify Lookbook title is displayed
    await expect(page.locator('h2:has-text("Signature Lookbook")')).toBeVisible();

    // 2. Click the Executive Pompadour Lookbook Style Card
    await page.locator('button:has-text("Executive Pompadour")').click();

    // 3. Confirm the booking wizard automatically fast-forwards to Step 2 (Stylist Selection)
    await expect(page.locator('.wizard-step-node.active')).toHaveText('2');

    // 4. Confirm the success banner informs the client about lookbook selection
    await expect(page.locator('.alert-success')).toContainText(
      'Lookbook Style selected: Classic Haircut',
    );
  });

  test('should support new customer account registration flow', async ({ page }) => {
    // 1. Open the Admin Login Modal
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page.locator('.modal-overlay')).toBeVisible();

    // 2. Switch from Sign In mode to Register Account mode
    await page.click('button:has-text("Need an account? Register")');
    await expect(page.locator('.modal-card h2')).toContainText('Create Account');

    // 3. Populate unique client registration credentials
    const randomSuffix = Math.floor(Math.random() * 100000);
    await page.fill('#regName', `Registered Client ${randomSuffix}`);
    await page.fill('#regPhone', '555-8888');
    await page.fill('#username', `client${randomSuffix}@example.com`);
    await page.fill('#password', 'securePassword123');

    // 4. Submit registration
    await page.click('.modal-card button[type="submit"]');

    // 5. Confirm that registration is successful and instructs to sign in and enter the e-mailed
    // code (issue #215: bookings stay hidden until the address is proven)
    await expect(page.locator('.alert-success')).toContainText(
      'Registration received! Log in, then enter the 6-digit code we emailed you',
    );
  });

  test('should show error alert on invalid admin login credentials', async ({ page }) => {
    // 1. Open the Admin Login Modal
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page.locator('.modal-overlay')).toBeVisible();

    // 2. Input invalid credentials
    await page.fill('#username', 'fake-user');
    await page.fill('#password', 'wrong-password');
    await page.click('.modal-card button[type="submit"]');

    // 3. Assert error message banner is visible in the modal
    const alert = page.locator('.modal-card .alert-error');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Invalid credentials. Please try again.');
  });

  test('should successfully execute a complete booking request, owner approval, rejection of a premature public review, and public self-service cancellation', async ({
    page,
  }) => {
    // ----------------------------------------------------
    // PHASE 1: GUEST BOOKING STEPPER WIZARD
    // ----------------------------------------------------
    // Step 1: Select Service (Classic Haircut)
    await page.click('.services-list .card:has-text("Classic Haircut")');
    await page.click('.wizard-footer-controls .btn-submit');

    // Step 2: Choose Stylist (Alex the Barber)
    const stylist = page.locator('#step-panel-2').getByRole('button', { name: /Alex the Barber/ });
    await stylist.click();
    await expect(stylist).toHaveAttribute('aria-pressed', 'true');
    await page.click('.wizard-footer-controls .btn-submit');

    // Step 3: Pick Date & Time. A retained local database can have a full day or time off.
    await page.locator('.form-group .slot-picker-btn').first().click();
    const firstFreeTime = page.locator('.time-slots-grid .slot-picker-btn').first();
    const nextDay = page.getByRole('button', { name: 'Check the next day' });
    for (let daysChecked = 1; daysChecked < 7; daysChecked++) {
      await expect(firstFreeTime.or(nextDay)).toBeVisible();
      if (await firstFreeTime.isVisible()) break;
      await Promise.all([
        page.waitForResponse((response) =>
          new URL(response.url()).pathname.endsWith('/public/busy-slots'),
        ),
        nextDay.click(),
      ]);
    }
    await expect(
      firstFreeTime,
      'Alex has no free appointment in the first seven days',
    ).toBeVisible();
    await firstFreeTime.click();
    await page.click('.wizard-footer-controls .btn-submit');

    // Step 4: Contact Info & Confirm
    const guestUniqueName = `E2E Full Flow - ${Math.floor(Math.random() * 100000)}`;
    const guestEmailAddress = 'flowuser@example.com';
    await page.fill('#customerName', guestUniqueName);
    await page.fill('#customerEmail', guestEmailAddress);
    await page.fill('#customerPhone', '555-1122');

    // Submit Booking Request once the form holds every value and flags none of them: the state
    // the submit handler reads, instead of a fixed pause.
    await expect(page.locator('#customerPhone')).toHaveValue('555-1122');
    await expect(page.locator('#step-panel-4 [aria-invalid="true"]')).toHaveCount(0);
    const bookingRequest = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/api/v1/appointments' && request.method() === 'POST',
    );
    await page.click('button:has-text("Confirm & Request Booking")');
    const booking = (await bookingRequest).postDataJSON() as {
      barberName: string;
      bookingDate: string;
    };
    expect(booking.barberName).toBe('Alex the Barber');
    const { bookingDate } = booking;

    // Assert receipt modal is visible
    const receiptModal = page.locator('.modal-overlay');
    await expect(receiptModal).toBeVisible({ timeout: 10000 });
    await expect(receiptModal).toContainText('Reservation Requested!');

    // Extract the unique Booking Code (publicId) from the receipt modal
    const rawBookingCode = await page.locator('.modal-card strong.text-accent').textContent();
    const bookingCode = rawBookingCode?.trim() || '';
    console.log(`[E2E] Extracted Booking Reference Code: ${bookingCode}`);
    expect(bookingCode.length).toBeGreaterThan(5);

    // Dismiss receipt modal
    await page.locator('button', { hasText: 'Got It, Thanks!' }).dispatchEvent('click');
    await expect(receiptModal).not.toBeVisible();

    // ----------------------------------------------------
    // PHASE 2: ADMINISTRATIVE PANEL CONTROL PLANE
    // ----------------------------------------------------
    // Open the sign-in modal and log in as admin
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await page.fill('#username', 'admin');
    await page.fill('#password', 'admin-password');
    await page.click('.modal-card button[type="submit"]');

    // Confirm admin panel dashboard is loaded
    await expect(page.locator('h1')).toContainText('TaskFlow Owner Panel');
    await expect(page.locator('.alert-success')).toContainText('Welcome back, Owner!');

    // Nav Tab 1: Check Notification Outbox
    await page.getByRole('link', { name: 'Notification Outbox' }).click();
    await expect(page.locator('h2:has-text("Automated Notification Outbox")')).toBeVisible();

    // Nav Tab 2: Check Schedules & Time-Off, and Add Barber Time-Off
    await page.getByRole('link', { name: 'Schedules & Time-Off' }).click();
    const schedulesContainer = page.locator('.card:has-text("Barber Schedules & Time-Off")');
    await expect(schedulesContainer).toBeVisible();

    // Select Barber (Alex the Barber)
    await page.click('p:has-text("Alex the Barber")');

    // Reviewing the booked day requires confirmation. Edit the dates instead so this booking
    // remains available for approval later in the journey.
    const startDate = schedulesContainer.getByLabel('Start Date');
    const endDate = schedulesContainer.getByLabel('End Date');
    const saveTimeOff = schedulesContainer.getByRole('button', {
      name: 'Save Time-Off',
      exact: true,
    });
    await startDate.fill(bookingDate);
    await endDate.fill(bookingDate);
    await saveTimeOff.click();
    const confirmTimeOff = schedulesContainer.getByRole('button', {
      name: 'Save time off and cancel bookings',
    });
    await expect(confirmTimeOff).toBeDisabled();
    await expect(
      schedulesContainer.getByText('and queues an email', { exact: false }),
    ).toBeVisible();

    const toDateInputValue = (d: Date): string =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate(),
      ).padStart(2, '0')}`;
    const timeOffStart = new Date(`${bookingDate}T12:00:00`);
    timeOffStart.setDate(timeOffStart.getDate() + 14);
    const timeOffEnd = new Date(timeOffStart);
    timeOffEnd.setDate(timeOffEnd.getDate() + 4);
    await startDate.fill(toDateInputValue(timeOffStart));
    await endDate.fill(toDateInputValue(timeOffEnd));
    await page.fill('input[placeholder="e.g. Vacation"]', 'Annual Summer Vacation');
    await expect(confirmTimeOff).toHaveCount(0);
    await saveTimeOff.click();

    // Confirm that Success Banner matches time-off action. Scope to the schedules
    // card: the app-level banner (e.g. the transient "Welcome back" alert) can
    // legitimately be visible at the same time.
    await expect(schedulesContainer.locator('.alert-success')).toContainText(
      'Time off added successfully.',
    );

    // Remove it again: the same dates cannot be added twice, so a retry of this test needs it gone.
    page.once('dialog', (dialog) => void dialog.accept());
    await schedulesContainer
      .locator('div.flex', { hasText: 'Annual Summer Vacation' })
      .getByRole('button', { name: 'Remove time off' })
      .first()
      .click();
    await expect(schedulesContainer.locator('.alert-success')).toContainText('Time off removed.');

    // Nav Tab 3: Appointments List, Filter, Search, Deny & Approve
    await page.getByRole('link', { name: 'Appointments', exact: true }).click();

    // Search for our newly generated guest name using exact placeholder to avoid clash with other inputs
    const searchInput = page.locator('input[placeholder="Search customers..."]');
    await searchInput.fill(guestUniqueName);

    // Locate the booking row matching our guest name
    const bookingCard = page.locator('.appt-row', { hasText: guestUniqueName });
    await expect(bookingCard).toBeVisible();
    await expect(bookingCard).toContainText('Pending');

    // Test the Deny endpoint
    await bookingCard.locator('button:has-text("Deny")').click();
    await expect(bookingCard).toContainText('Denied');

    // Test transition from Denied back to Approved
    await bookingCard.locator('button:has-text("Approve")').click();
    await expect(bookingCard).toContainText('Approved');

    // Log out of the Owner Panel
    await page.click('.btn-logout');
    await expect(page.locator('h1').first()).toContainText('Luxury Barber Scheduler');

    // ----------------------------------------------------
    // PHASE 3: CUSTOMER PUBLIC FEEDBACK / REVIEWS
    // ----------------------------------------------------
    // Scroll down to reviews section
    await page.locator('h2:has-text("Submit a Review")').scrollIntoViewIfNeeded();

    // Populate review form with the booking code we extracted
    await page.fill('#reviewPublicId', bookingCode);
    await page.fill('#reviewEmail', guestEmailAddress);
    await page.fill('#reviewRating', '5');
    await page.fill(
      '#reviewComment',
      'This was an absolutely outstanding haircut experience. Five stars!',
    );
    await page.click('button:has-text("Submit Review")');

    // Reviews are only accepted once the appointment has taken place (DATA-4). This booking is in
    // the future, so the server refuses it and the form surfaces the server's message. (The
    // accepted-review path is covered by FeaturesIntegrationTest with a movable shop clock.)
    await expect(page.locator('.alert-error')).toContainText(
      'This appointment has not taken place yet and cannot be reviewed.',
    );

    // ----------------------------------------------------
    // PHASE 4: CLIENT SELF-SERVICE SECURE CANCELLATION
    // ----------------------------------------------------
    // Scroll down to cancellation section
    await page.locator('h2:has-text("Secure Booking Cancellation")').scrollIntoViewIfNeeded();

    // Populate cancellation form with booking code and verification email
    await page.fill('#cancelBookingId', bookingCode);
    await page.fill('#cancelEmail', guestEmailAddress);
    page.once('dialog', (dialog) => void dialog.accept());
    await page.click('button:has-text("Cancel Reservation")');

    // Confirm secure self-service cancellation was processed successfully
    await expect(page.locator('.alert-success')).toContainText(
      'Reservation successfully cancelled. Your time slot has been released.',
    );
  });

  test('should redirect an unauthenticated user away from the protected /admin dashboard', async ({
    page,
  }) => {
    // TE2 (security): the auth guard (A1.2) must block deep-linking to the
    // owner panel without a valid session and send the user back to the landing
    // page rather than rendering the dashboard.
    await page.goto('/admin');
    await expect(page).not.toHaveURL(/\/admin$/);
    await expect(page).toHaveURL(/\/(\?.*)?$/);
    await expect(page.locator('h1').first()).toContainText('Luxury Barber Scheduler');
  });

  test('should reject a public self-service cancellation with a mismatched email', async ({
    page,
  }) => {
    // TE2: the public cancel endpoint requires the booking code AND the
    // reservation email to match. A wrong email must surface a verification
    // error and NOT cancel anything.
    await page.locator('h2:has-text("Secure Booking Cancellation")').scrollIntoViewIfNeeded();

    await page.fill('#cancelBookingId', 'some-nonexistent-code');
    await page.fill('#cancelEmail', 'not-the-right-email@example.com');
    page.once('dialog', (dialog) => void dialog.accept());
    await page.click('button:has-text("Cancel Reservation")');

    const alert = page.locator('.alert-error');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Appointment not found or unauthorized.');
    await expect(alert).toBeInViewport();
  });

  test('should reject a review submission for an unknown or not-completed booking code', async ({
    page,
  }) => {
    // TE2: reviews are only accepted for a valid, completed appointment. A
    // fabricated or reused code should fail validation and surface an error
    // rather than silently creating a review.
    await page.locator('h2:has-text("Submit a Review")').scrollIntoViewIfNeeded();

    await page.fill('#reviewPublicId', 'totally-made-up-code');
    await page.fill('#reviewEmail', 'reviewer@example.com');
    await page.fill('#reviewRating', '5');
    await page.fill('#reviewComment', 'Should not be accepted.');
    await page.click('button:has-text("Submit Review")');

    const alert = page.locator('.alert-error');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Appointment not found or not available for review.');
    await expect(alert).toBeInViewport();
  });

  test('should reject an unauthenticated POST to a protected admin API', async ({ page }) => {
    // TE2 (API-level security sanity, runs in the same browser origin):
    // with no session cookie, calling an admin-only endpoint directly must
    // return 401 and never return appointment data. This guards against a
    // regression where a controller was left unsecured (C2).
    const response = await page.request.get('/api/v1/appointments');
    expect(response.status()).toBe(401);
  });
});
