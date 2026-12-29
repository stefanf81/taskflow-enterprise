import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { Component, WritableSignal, signal } from '@angular/core';
import {
  DEFAULT_SHOP_RULES,
  DEFAULT_TIME_SLOTS,
  addDays,
  RESCHEDULE_DAY_COUNT,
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

/** Opens and closes the picker the way its real hosts do: behind an `@if`. */
@Component({
  imports: [ReschedulePicker],
  template: `
    <button id="opener" type="button">Reschedule</button>
    <input id="elsewhere" aria-label="Elsewhere" />
    @if (open()) {
      <app-reschedule-picker publicId="abc-1" (cancelled)="open.set(false)" />
    }
  `,
})
class PickerHost {
  readonly open = signal(false);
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

  describe('keyboard focus', () => {
    let host: ComponentFixture<PickerHost>;
    const opener = () =>
      (host.nativeElement as HTMLElement).querySelector('#opener') as HTMLButtonElement;
    const openPicker = async () => {
      opener().focus();
      host.componentInstance.open.set(true);
      host.detectChanges();
      await answerAvailability();
    };

    beforeEach(() => {
      host = TestBed.createComponent(PickerHost);
      host.detectChanges();
    });

    it('goes back to the control that opened the picker when it closes', async () => {
      await openPicker();
      const close = Array.from(
        (host.nativeElement as HTMLElement).querySelectorAll('app-reschedule-picker button'),
      ).find((b) => b.textContent?.trim() === 'Close') as HTMLButtonElement;
      close.focus();
      close.click(); // the host closes the picker on (cancelled)
      host.detectChanges();
      await Promise.resolve();

      expect(host.nativeElement.querySelector('app-reschedule-picker')).toBeNull();
      expect(document.activeElement).toBe(opener());
    });

    it('is left alone when the user has already moved it elsewhere', async () => {
      await openPicker();
      const elsewhere = (host.nativeElement as HTMLElement).querySelector(
        '#elsewhere',
      ) as HTMLInputElement;
      elsewhere.focus();
      host.componentInstance.open.set(false);
      host.detectChanges();
      await Promise.resolve();

      expect(document.activeElement).toBe(elsewhere);
    });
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

  it('re-checks the day when the host asks and drops a chosen slot that is now taken', async () => {
    const days = rescheduleDates(shopWallClock(zone), DEFAULT_SHOP_RULES, DEFAULT_TIME_SLOTS);
    picker.selectedDate.set(days[1] as string);
    await answerAvailability();
    picker.selectedTime.set('13:00');

    // A re-check that finds the slot still free keeps it.
    fixture.componentRef.setInput('recheck', 1);
    TestBed.tick();
    httpMock.expectOne((req) => req.url.includes('/availability')).flush(['10:00']);
    await fixture.whenStable();
    expect(picker.selectedTime()).toBe('13:00');

    // One that finds it taken (the parent's save was refused) clears it: Save is disabled again.
    fixture.componentRef.setInput('recheck', 2);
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

  it('blocks saving during a recheck and after a failed availability response', async () => {
    picker.selectedDate.set(picker.dates()[1]!);
    await answerAvailability();
    picker.selectedTime.set('13:00');
    const confirmed = vi.fn();
    fixture.componentInstance.confirmed.subscribe(confirmed);
    fixture.detectChanges();
    const save = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Save new time'),
    )!;
    expect(save.disabled).toBe(false);

    fixture.componentRef.setInput('recheck', 1);
    TestBed.tick();
    const recheck = httpMock.expectOne((req) => req.url.includes('/availability'));
    expect(save.disabled).toBe(true);
    // Dispatch even on a disabled button to exercise the handler's own guard.
    save.dispatchEvent(new MouseEvent('click'));
    recheck.flush(null, { status: 503, statusText: 'Service Unavailable' });
    await fixture.whenStable();
    expect(picker.selectedTime()).toBe('13:00');
    expect(save.disabled).toBe(true);
    save.dispatchEvent(new MouseEvent('click'));
    expect(confirmed).not.toHaveBeenCalled();

    fixture.componentRef.setInput('recheck', 2);
    await answerAvailability();
    expect(save.disabled).toBe(false);
    save.click();
    expect(confirmed).toHaveBeenCalledWith({
      bookingDate: picker.selectedDate(),
      bookingTime: '13:00',
    });
  });

  it("offers and preselects the booking's own day when it is weeks ahead", async () => {
    const all = rescheduleDates(
      shopWallClock(zone),
      DEFAULT_SHOP_RULES,
      DEFAULT_TIME_SLOTS,
      Infinity,
    );
    const own = all.at(-1) as string;
    fixture = TestBed.createComponent(ReschedulePicker);
    fixture.componentRef.setInput('publicId', 'abc-1');
    fixture.componentRef.setInput('currentDate', own);
    fixture.detectChanges();
    await answerAvailability();
    picker = fixture.componentInstance as unknown as PickerInternals;

    expect(picker.dates()).toEqual([...all.slice(0, RESCHEDULE_DAY_COUNT), own]);
    expect(picker.selectedDate()).toBe(own);
  });

  it('shows more dates up to the end of the booking window and moves focus to them', async () => {
    const all = rescheduleDates(
      shopWallClock(zone),
      DEFAULT_SHOP_RULES,
      DEFAULT_TIME_SLOTS,
      Infinity,
    );
    const element = fixture.nativeElement as HTMLElement;
    const more = () =>
      Array.from(element.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Show more dates'),
      );
    const selected = picker.selectedDate();
    fixture.detectChanges();
    expect(picker.dates()).toHaveLength(RESCHEDULE_DAY_COUNT);

    more()?.click();
    await fixture.whenStable();
    expect(picker.dates()).toEqual(all.slice(0, 2 * RESCHEDULE_DAY_COUNT));
    expect(document.activeElement).toBe(
      element.querySelectorAll('button[aria-pressed]')[RESCHEDULE_DAY_COUNT],
    );

    for (let clicks = 0; more() && clicks < 20; clicks++) {
      more()?.click();
      await fixture.whenStable();
    }
    expect(picker.dates()).toEqual(all);
    expect(more()).toBeUndefined();
    expect(picker.selectedDate()).toBe(selected);
  });

  it('preselects the day the booking is on, or the first open one', () => {
    const days = rescheduleDates(shopWallClock(zone), DEFAULT_SHOP_RULES, DEFAULT_TIME_SLOTS);

    // No current date given in beforeEach: the first open day.
    expect(picker.selectedDate()).toBe(days[0]);
  });
});
