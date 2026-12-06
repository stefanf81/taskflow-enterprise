import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { WritableSignal } from '@angular/core';
import {
  DEFAULT_SHOP_RULES,
  DEFAULT_TIME_SLOTS,
  addDays,
  rescheduleDates,
  shopWallClock,
} from '@taskflow/domain';
import { ReschedulePicker } from './reschedule-picker';
import { ShopClock } from '../shop-clock';

/** The protected selection signals, which only a test reaches into. */
interface PickerInternals {
  selectedDate: WritableSignal<string>;
  selectedTime: WritableSignal<string>;
  dates: () => string[];
}

describe('ReschedulePicker', () => {
  let fixture: ComponentFixture<ReschedulePicker>;
  let picker: PickerInternals;
  let httpMock: HttpTestingController;
  let shopClock: ShopClock;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  /**
   * Answers every availability lookup the resource starts (from an effect) and lets it settle. A
   * changed day re-keys the lookup, so answering one can start the next: drain until none is left.
   */
  const answerAvailability = async () => {
    for (let round = 0; round < 5; round++) {
      TestBed.tick();
      const pending = httpMock.match((req) => req.url.includes('/availability'));
      pending.forEach((req) => req.flush([]));
      if (pending.length === 0) break;
    }
    await fixture.whenStable();
  };

  const answerShopInfo = (rules = DEFAULT_SHOP_RULES) => {
    TestBed.tick();
    httpMock
      .match((req) => req.url.includes('/public/shop'))
      .forEach((req) => req.flush({ ...rules, timeZone: zone }));
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(ReschedulePicker);
    fixture.componentRef.setInput('publicId', 'abc-1');
    httpMock = TestBed.inject(HttpTestingController);
    shopClock = TestBed.inject(ShopClock);
    fixture.detectChanges();
    answerShopInfo();
    await answerAvailability();
    picker = fixture.componentInstance as unknown as PickerInternals;
  });

  afterEach(async () => {
    await answerAvailability();
    httpMock.verify();
  });

  it('keeps the chosen day and time while the shop clock ticks', async () => {
    const days = rescheduleDates(shopWallClock(zone), DEFAULT_SHOP_RULES, DEFAULT_TIME_SLOTS);
    expect(days.length).toBeGreaterThan(1);

    picker.selectedDate.set(days[1] as string);
    await answerAvailability();
    picker.selectedTime.set('13:00');

    // watch() ticks every minute and on every tab focus; confirm() ticks too. A tick must not
    // move the booking the customer is about to confirm.
    shopClock.tick();
    await fixture.whenStable();

    expect(picker.selectedDate()).toBe(days[1]);
    expect(picker.selectedTime()).toBe('13:00');
  });

  it('keeps the chosen day when the open days really change, while it is still open', async () => {
    const days = rescheduleDates(shopWallClock(zone), DEFAULT_SHOP_RULES, DEFAULT_TIME_SLOTS);
    expect(days.length).toBeGreaterThan(2);

    picker.selectedDate.set(days[1] as string);
    await answerAvailability();

    // A shorter booking window (an admin changed it) genuinely shortens the list. It ends on the
    // chosen day: a fixed width would depend on the hour the suite runs, because once today's last
    // slot has passed (and on closed days) the second open day lies further out than two days.
    const today = shopWallClock(zone);
    let maxAdvanceDays = 0;
    while (addDays(today, maxAdvanceDays) !== days[1]) maxAdvanceDays++;
    shopClock.reload();
    answerShopInfo({ ...DEFAULT_SHOP_RULES, maxAdvanceDays });
    await answerAvailability();

    expect(picker.dates().length).toBeLessThan(days.length);
    expect(picker.selectedDate()).toBe(days[1]);
  });

  it('re-checks the day on request and drops a chosen slot that is now taken', async () => {
    const days = rescheduleDates(shopWallClock(zone), DEFAULT_SHOP_RULES, DEFAULT_TIME_SLOTS);
    picker.selectedDate.set(days[1] as string);
    await answerAvailability();
    picker.selectedTime.set('13:00');

    // A re-check that finds the slot still free keeps it.
    (fixture.componentInstance as ReschedulePicker).reloadAvailability();
    TestBed.tick();
    httpMock.expectOne((req) => req.url.includes('/availability')).flush(['10:00']);
    await fixture.whenStable();
    expect(picker.selectedTime()).toBe('13:00');

    // One that finds it taken (the parent's save was refused) clears it: Save is disabled again.
    (fixture.componentInstance as ReschedulePicker).reloadAvailability();
    TestBed.tick();
    httpMock.expectOne((req) => req.url.includes('/availability')).flush(['13:00']);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(picker.selectedTime()).toBe('');
    const save = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeList).find(
      (button) => button.textContent?.includes('Save new time'),
    ) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it('preselects the day the booking is on, or the first open one', () => {
    const days = rescheduleDates(shopWallClock(zone), DEFAULT_SHOP_RULES, DEFAULT_TIME_SLOTS);

    // No current date given in beforeEach: the first open day.
    expect(picker.selectedDate()).toBe(days[0]);
  });
});
