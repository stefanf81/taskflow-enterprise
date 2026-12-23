import { TestBed, ComponentFixture } from '@angular/core/testing';
import { Component, DestroyRef, computed, inject } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing';
import { FlashMessages } from '../../core/ui/flash-messages';
import { ShopClock } from '../../core/shop-clock';
import { BookingStore } from './booking.store';
import { BookingWizard } from './booking-wizard';
import { DEFAULT_SHOP_RULES, isOpenAt } from '@taskflow/domain';

/** Monday 2026-10-12, 14:30 local time. */
const MONDAY_AFTERNOON = new Date(2026, 9, 12, 14, 30);

@Component({ template: '' })
class TestHost {
  readonly store = inject(BookingStore);
}

describe('BookingStore clock (FE-5)', () => {
  let store: BookingStore;
  let httpMock: HttpTestingController;
  let fixture: ComponentFixture<TestHost>;

  /** Answers the availability lookup the resource has started (from an effect) and lets it settle. */
  const flushBusySlots = async (busy: string[] = []) => {
    TestBed.tick();
    httpMock.match((r) => r.url.includes('/public/busy-slots')).forEach((r) => r.flush(busy));
    await fixture.whenStable();
  };

  beforeEach(async () => {
    // Fake only Date: Angular's own scheduling keeps real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(MONDAY_AFTERNOON);

    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(TestHost);
    store = fixture.componentInstance.store;
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    httpMock.match((r) => r.url.includes('/api/v1/catalog')).forEach((r) => r.flush([]));
    httpMock.match((r) => r.url.includes('/barber-ratings')).forEach((r) => r.flush([]));
    httpMock.match((r) => r.url === '/api/v1/barbers').forEach((r) => r.flush([]));
    // The shop's zone is the machine's own, so the wizard's clock is unchanged in these specs.
    httpMock
      .match((r) => r.url.includes('/public/shop'))
      .forEach((r) =>
        r.flush({
          ...DEFAULT_SHOP_RULES,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      );
    await fixture.whenStable();
    store.refreshToday();
  });

  afterEach(() => {
    TestBed.tick();
    httpMock.match((r) => r.url.includes('/public/busy-slots')).forEach((r) => r.flush([]));
    httpMock.verify();
    vi.useRealTimers();
  });

  it('starts the date carousel at today', () => {
    const days = store.upcomingBookingDays();
    expect(store.today()).toBe('2026-10-12');
    expect(days[0]?.dateStr).toBe('2026-10-12');
    expect(days).toHaveLength(7);
    expect(days.some((d) => d.dayName === 'Sun')).toBe(false);
  });

  it('moves the carousel on when the day changes (it is no longer frozen)', () => {
    vi.setSystemTime(new Date(2026, 9, 13, 9, 0));
    store.refreshToday();

    expect(store.today()).toBe('2026-10-13');
    expect(store.upcomingBookingDays()[0]?.dateStr).toBe('2026-10-13');
  });

  it('drops today from the carousel once no slot is left', () => {
    vi.setSystemTime(new Date(2026, 9, 12, 17, 0));
    store.refreshToday();

    expect(store.upcomingBookingDays()[0]?.dateStr).toBe('2026-10-13');
  });

  it('locks slots that already started today and nothing on later days', async () => {
    store.selectBookingDate('2026-10-12');
    await flushBusySlots();

    expect(['09:00', '11:00', '13:00', '14:00'].every((s) => store.isSlotPast(s))).toBe(true);
    expect(store.isSlotPast('15:00')).toBe(false);
    expect(store.isSlotPast('16:00')).toBe(false);

    store.selectBookingDate('2026-10-14');
    await flushBusySlots();
    expect(store.isSlotPast('09:00')).toBe(false);
  });

  it('preselects the first slot still open when picking today', async () => {
    expect(store.bookingTime()).toBe('');

    store.selectBookingDate('2026-10-12');
    await flushBusySlots();

    expect(store.bookingTime()).toBe('15:00');
    expect(store.isStepValid(3)).toBe(true);
  });

  it('only offers slots within a short day before and after the availability lookup', async () => {
    TestBed.inject(ShopClock).reload();
    TestBed.tick();
    httpMock.expectOne('/api/v1/appointments/public/shop').flush({
      ...DEFAULT_SHOP_RULES,
      openingHours: [{ dayOfWeek: 6, opens: '10:00', closes: '14:00' }],
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    await fixture.whenStable();

    store.selectBookingDate('2026-10-17');
    const freeSlots = () => store.freeSlotGroups().flatMap((group) => group.slots);
    expect(store.bookingTime()).toBe('10:00');
    expect(freeSlots()).toEqual(['10:00', '11:00', '13:00']);
    store.selectTimeSlot('14:00');
    expect(store.bookingTime()).toBe('10:00');

    await flushBusySlots(['11:00']);
    expect(freeSlots()).toEqual(['10:00', '13:00']);
    expect(store.isStepValid(3)).toBe(true);

    vi.setSystemTime(new Date(2026, 9, 17, 14, 30));
    store.refreshToday();
    expect(store.bookingDate()).toBe('');
    expect(store.upcomingBookingDays()[0]?.dateStr).toBe('2026-10-24');
  });

  it('refuses to select a past slot and keeps step 3 invalid for one', async () => {
    store.selectBookingDate('2026-10-12');
    await flushBusySlots();

    store.selectTimeSlot('11:00');
    expect(store.bookingTime()).toBe('15:00');

    store.selectTimeSlot('16:00');
    expect(store.bookingTime()).toBe('16:00');

    store.bookingModel.update((m) => ({ ...m, bookingTime: '10:00' }));
    expect(store.isStepValid(3)).toBe(false);
  });

  it('re-validates the selected date when the day rolls over', async () => {
    store.selectBookingDate('2026-10-12');
    await flushBusySlots(['16:00']);
    expect(store.bookingDate()).toBe('2026-10-12');
    expect(store.busySlots()).toEqual(['16:00']);

    vi.setSystemTime(new Date(2026, 9, 13, 8, 0));
    store.refreshToday();

    expect(store.bookingDate()).toBe('');
    expect(store.busySlots()).toEqual([]);
    expect(TestBed.inject(FlashMessages).errorMessage()).toBe(
      'The date you selected is no longer available. Please pick a new date.',
    );
    expect(store.isStepValid(3)).toBe(false);
  });

  it('re-validates the selected time when it starts while the wizard is open', async () => {
    store.selectBookingDate('2026-10-12');
    await flushBusySlots();
    expect(store.bookingTime()).toBe('15:00');

    vi.setSystemTime(new Date(2026, 9, 12, 15, 30));
    store.refreshToday();

    expect(store.bookingDate()).toBe('2026-10-12');
    expect(store.bookingTime()).toBe('16:00');
  });

  it('never submits a time the customer did not pick (it started while the form was open)', () => {
    store.bookingModel.set({
      customerName: 'Jane',
      customerEmail: 'jane@example.com',
      customerPhone: '555-0100',
      barberName: 'No Preference (First Available)',
      bookingDate: '2026-10-12',
      bookingTime: '15:00',
      serviceType: 'Classic Haircut',
    });
    store.activeStep.set(4);

    vi.setSystemTime(new Date(2026, 9, 12, 15, 5));
    store.submitBooking();

    expect(TestBed.inject(FlashMessages).errorMessage()).toBe(
      'That time has already passed. Please pick a later slot.',
    );
    expect(store.activeStep()).toBe(3);
    httpMock.expectNone('/api/v1/appointments');
  });

  it('rejects a date beyond 90 days or in the past from the picker', async () => {
    store.selectBookingDate('2026-10-11');
    expect(store.bookingDate()).toBe('');
    store.selectBookingDate('2027-02-20');
    expect(store.bookingDate()).toBe('');
    store.selectBookingDate('2027-01-11'); // 91 days ahead
    expect(store.bookingDate()).toBe('');
    store.selectBookingDate('2027-01-09'); // 89 days ahead (a Saturday)
    expect(store.bookingDate()).toBe('2027-01-09');
    await flushBusySlots();
  });
});

describe('BookingStore.watchToday lifecycle (FE-5)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 12, 23, 59, 0));
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const makeOwner = () => {
    const callbacks: (() => void)[] = [];
    const owner = {
      onDestroy: (cb: () => void) => {
        callbacks.push(cb);
        return () => undefined;
      },
    } as unknown as DestroyRef;
    return { owner, destroy: () => callbacks.forEach((cb) => cb()) };
  };

  const setVisibility = (state: DocumentVisibilityState) =>
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });

  it('refreshes on entry, at local midnight, and on tab re-focus; cleans up on destroy', () => {
    const store = TestBed.inject(BookingStore);
    const { owner, destroy } = makeOwner();

    store.watchToday(owner);
    expect(store.today()).toBe('2026-10-12');

    // Midnight timer: one minute (+1s grace) away.
    vi.advanceTimersByTime(59_000);
    expect(store.today()).toBe('2026-10-12');
    vi.advanceTimersByTime(2_000);
    expect(store.today()).toBe('2026-10-13');
    // ...and it re-arms for the next midnight.
    expect(vi.getTimerCount()).toBe(1);

    // A hidden tab ignores the event; a visible one refreshes.
    vi.setSystemTime(new Date(2026, 9, 14, 8, 0));
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(store.today()).toBe('2026-10-13');
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(store.today()).toBe('2026-10-14');

    destroy();
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(new Date(2026, 9, 20, 8, 0));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(store.today()).toBe('2026-10-14');
  });

  it('re-arms the midnight timer for the shop time zone once /public/shop resolves', async () => {
    // 14:59Z is 14:59 in UTC, and 23:59 in Asia/Tokyo (1 minute before Tokyo's midnight).
    vi.setSystemTime(new Date('2026-10-12T14:59:00Z'));
    const httpMock = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(BookingStore);
    const { owner, destroy } = makeOwner();

    store.watchToday(owner);
    TestBed.tick();
    httpMock
      .match((r) => r.url.includes('/public/shop'))
      .forEach((r) => r.flush({ ...DEFAULT_SHOP_RULES, timeZone: 'Asia/Tokyo' }));
    await Promise.resolve();
    TestBed.tick();

    expect(store.today()).toBe('2026-10-12');
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(61_000);
    expect(store.today()).toBe('2026-10-13');

    destroy();
    httpMock.match(() => true);
  });

  it('ShopClock.watch updates computed consumers as open/closed boundaries pass', () => {
    vi.setSystemTime(new Date(2026, 9, 12, 16, 59, 30)); // Monday 16:59:30 (open until 17:00)
    const shopClock = TestBed.inject(ShopClock);
    const { owner, destroy } = makeOwner();
    const openNow = computed(() => isOpenAt(shopClock.now(), DEFAULT_SHOP_RULES));

    shopClock.watch(owner);
    expect(openNow()).toBe(true);

    vi.advanceTimersByTime(60_000); // Monday 17:00:30 (closed)
    expect(openNow()).toBe(false);

    destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('BookingWizard UI (FE-5, FE-10, FE-11, FE-1)', () => {
  let fixture: ComponentFixture<BookingWizard>;
  let store: BookingStore;
  let httpMock: HttpTestingController;

  const el = () => fixture.nativeElement as HTMLElement;
  const buttons = () => Array.from(el().querySelectorAll('button'));
  /** Answers the availability lookup with `respond`, lets it settle and re-renders. */
  const answerBusySlots = async (respond: (req: TestRequest) => void) => {
    TestBed.tick();
    httpMock.match((r) => r.url.includes('/public/busy-slots')).forEach(respond);
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(MONDAY_AFTERNOON);
    TestBed.configureTestingModule({
      imports: [BookingWizard],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(BookingWizard);
    store = TestBed.inject(BookingStore);
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    httpMock
      .match((r) => r.url.includes('/api/v1/catalog'))
      .forEach((r) =>
        r.flush([
          {
            id: 1,
            name: 'Classic Haircut',
            price: 25,
            durationMinutes: 30,
            category: 'hair',
            description: 'd',
          },
        ]),
      );
    httpMock.match((r) => r.url.includes('/barber-ratings')).forEach((r) => r.flush([]));
    httpMock.match((r) => r.url === '/api/v1/barbers').forEach((r) => r.flush([]));
    // The shop's zone is the machine's own, so the wizard's clock is unchanged in these specs.
    httpMock
      .match((r) => r.url.includes('/public/shop'))
      .forEach((r) =>
        r.flush({
          ...DEFAULT_SHOP_RULES,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      );
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    httpMock.match(() => true);
    vi.useRealTimers();
  });

  it('offers only the slots that have not started today, grouped by part of the day', async () => {
    store.activeStep.set(3);
    store.selectBookingDate('2026-10-12');
    await answerBusySlots((r) => r.flush([]));

    const slotButtons = Array.from(
      el().querySelectorAll<HTMLButtonElement>('.time-slots-grid .slot-picker-btn'),
    );
    // 09:00 10:00 11:00 13:00 14:00 are over; nothing is struck out, labelled or disabled.
    expect(slotButtons.map((b) => b.textContent?.trim())).toEqual(['3:00 PM', '4:00 PM']);
    expect(slotButtons.every((b) => !b.disabled)).toBe(true);
    expect(el().textContent).not.toContain('Passed');
    // The morning is over, so only the afternoon group is left.
    const headings = Array.from(el().querySelectorAll('[id^="slot-group-"]')).map((h) =>
      h.textContent?.trim(),
    );
    expect(headings).toEqual(['Afternoon']);
  });

  const timeButtons = () =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('.time-slots-grid .slot-picker-btn')).map(
      (b) => b.textContent?.trim(),
    );
  const slotHeadings = () =>
    Array.from(el().querySelectorAll('[id^="slot-group-"]')).map((h) => h.textContent?.trim());

  it('hides the taken slots and groups the free ones into morning and afternoon', async () => {
    store.activeStep.set(3);
    store.selectBookingDate('2026-10-13');
    await answerBusySlots((r) => r.flush(['10:00', '14:00']));

    expect(slotHeadings()).toEqual(['Morning', 'Afternoon']);
    expect(timeButtons()).toEqual(['9:00 AM', '11:00 AM', '1:00 PM', '3:00 PM', '4:00 PM']);
    expect(el().textContent).not.toContain('Taken');
    expect(el().querySelectorAll('.time-slots-grid .slot-picker-btn[disabled]')).toHaveLength(0);
  });

  it('drops a group once all of its slots are taken', async () => {
    store.activeStep.set(3);
    store.selectBookingDate('2026-10-13');
    await answerBusySlots((r) => r.flush(['09:00', '10:00', '11:00']));

    expect(slotHeadings()).toEqual(['Afternoon']);
  });

  it('says a day is full and offers the next bookable day', async () => {
    store.activeStep.set(3);
    store.selectBookingDate('2026-10-17'); // a Saturday: the next bookable day skips Sunday
    await answerBusySlots((r) =>
      r.flush(['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00']),
    );

    expect(timeButtons()).toEqual([]);
    expect(el().querySelector('#step-panel-3 [role="status"]')?.textContent).toContain(
      'No free times left on this day.',
    );

    buttons()
      .find((b) => b.textContent?.trim() === 'Check the next day')!
      .click();
    await answerBusySlots((r) => r.flush([]));

    expect(store.bookingDate()).toBe('2026-10-19');
    expect(timeButtons().length).toBeGreaterThan(0);
  });

  it('pages the date carousel through the whole booking window', async () => {
    store.activeStep.set(3);
    fixture.detectChanges();
    const chips = () =>
      Array.from(el().querySelectorAll('.date-chip-btn')).map((chip) =>
        ['.date-chip-weekday', '.date-chip-day', '.date-chip-month']
          .map((part) => chip.querySelector(part)?.textContent?.trim())
          .join(' '),
      );
    const pager = (label: string) =>
      el().querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;

    expect(chips()[0]).toBe('Mon 12 Oct'); // 14:30: the 15:00 and 16:00 slots are still free
    expect(pager('Earlier days').disabled).toBe(true);
    expect(el().textContent).toContain('12 Oct \u2013 19 Oct');

    pager('Later days').click();
    fixture.detectChanges();

    expect(chips()[0]).toBe('Tue 20 Oct');
    expect(pager('Earlier days').disabled).toBe(false);
    expect(chips()).toHaveLength(7);

    pager('Earlier days').click();
    fixture.detectChanges();
    expect(chips()[0]).toBe('Mon 12 Oct');
  });

  it('shows the carousel page of the chosen day when step 3 is entered again', async () => {
    store.activeStep.set(3);
    store.showLaterDays();
    store.selectBookingDate(store.upcomingBookingDays()[2]!.dateStr); // 22 Oct
    store.activeStep.set(2);
    fixture.detectChanges();
    store.showEarlierDays();

    store.activeStep.set(3);
    fixture.detectChanges();

    expect(store.dayPage()).toBe(1);
    expect(el().querySelector('.date-chip-btn.slot-selected')?.textContent).toContain('22');
  });

  it('shows an error with a retry (not an all-free grid) when availability fails to load', async () => {
    store.activeStep.set(3);
    store.selectBookingDate('2026-10-13');
    await answerBusySlots((r) => r.flush(null, { status: 503, statusText: 'Service Unavailable' }));

    expect(el().textContent).toContain('Could not check availability. Please try again.');
    expect(
      buttons().some(
        (b) => b.classList.contains('slot-picker-btn') && b.textContent?.includes('PM'),
      ),
    ).toBe(false);
    const next = buttons().find((b) => b.textContent?.includes('Next')) as HTMLButtonElement;
    expect(next.disabled).toBe(true);

    buttons()
      .find((b) => b.textContent?.trim() === 'Retry')!
      .click();
    await answerBusySlots((r) => r.flush([]));

    expect(el().textContent).not.toContain('Could not check availability');
    expect(next.disabled).toBe(false);
  });

  it('shows the email field message for "a@b" before submit (once the field is left)', () => {
    store.activeStep.set(4);
    store.bookingModel.update((m) => ({ ...m, customerEmail: 'a@b' }));
    fixture.detectChanges();
    el().querySelector('#customerEmail')!.dispatchEvent(new Event('blur'));
    fixture.detectChanges();

    expect(el().querySelector('#customerEmail-error')?.textContent).toContain(
      'Invalid email format',
    );
    expect(el().querySelector('#customerEmail')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('keeps rendering with retry prompts when the catalog and roster fail to load', async () => {
    store.retryCatalog();
    store.retryRoster();
    fixture.detectChanges();
    httpMock
      .match((r) => r.url.includes('/api/v1/catalog') || r.url === '/api/v1/barbers')
      .forEach((r) => r.flush(null, { status: 500, statusText: 'Server Error' }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(el().textContent).toContain('Could not load service catalog.');
    expect(buttons().some((b) => b.textContent?.trim() === 'Retry')).toBe(true);

    store.activeStep.set(2);
    fixture.detectChanges();
    expect(el().textContent).toContain('Could not load the barber directory.');
    expect(el().textContent).toContain('No Preference');
  });
});

describe('BookingStore clock in the shop time zone', () => {
  it('follows the zone the backend reports, not the visitor clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 23:30 UTC on Monday 12 October: still Monday in New York, already Tuesday in Tokyo.
    vi.setSystemTime(new Date('2026-10-12T23:30:00Z'));
    try {
      TestBed.configureTestingModule({
        imports: [TestHost],
        providers: [provideHttpClient(), provideHttpClientTesting()],
      });
      const fixture = TestBed.createComponent(TestHost);
      const store = fixture.componentInstance.store;
      const httpMock = TestBed.inject(HttpTestingController);
      fixture.detectChanges();
      httpMock.match((r) => r.url.includes('/api/v1/catalog')).forEach((r) => r.flush([]));
      httpMock.match((r) => r.url.includes('/barber-ratings')).forEach((r) => r.flush([]));
      httpMock.match((r) => r.url === '/api/v1/barbers').forEach((r) => r.flush([]));

      httpMock
        .expectOne((r) => r.url === '/api/v1/appointments/public/shop')
        .flush({ ...DEFAULT_SHOP_RULES, timeZone: 'Asia/Tokyo' });
      await fixture.whenStable();
      expect(store.today()).toBe('2026-10-13');

      // Not a one-off: the zone drives the past-slot decision too (08:30 in Tokyo).
      expect(store.isSlotUnavailable('09:00')).toBe(true); // no date picked yet
      store.bookingModel.update((m) => ({ ...m, bookingDate: '2026-10-13' }));
      expect(store.isSlotUnavailable('08:00')).toBe(true);
      expect(store.isSlotUnavailable('09:00')).toBe(false);

      httpMock.match((r) => r.url.includes('/public/busy-slots')).forEach((r) => r.flush([]));
      httpMock.verify();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the visitor clock when the zone cannot be loaded', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 12, 14, 30));
    try {
      TestBed.configureTestingModule({
        imports: [TestHost],
        providers: [provideHttpClient(), provideHttpClientTesting()],
      });
      const fixture = TestBed.createComponent(TestHost);
      const store = fixture.componentInstance.store;
      const httpMock = TestBed.inject(HttpTestingController);
      fixture.detectChanges();
      httpMock.match((r) => r.url.includes('/api/v1/catalog')).forEach((r) => r.flush([]));
      httpMock.match((r) => r.url.includes('/barber-ratings')).forEach((r) => r.flush([]));
      httpMock.match((r) => r.url === '/api/v1/barbers').forEach((r) => r.flush([]));
      httpMock
        .expectOne((r) => r.url === '/api/v1/appointments/public/shop')
        .flush('down', { status: 503, statusText: 'Service Unavailable' });
      await fixture.whenStable();

      expect(store.today()).toBe('2026-10-12');
      httpMock.verify();
    } finally {
      vi.useRealTimers();
    }
  });
});
