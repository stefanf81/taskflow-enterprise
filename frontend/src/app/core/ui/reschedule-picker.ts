import {
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChildren,
} from '@angular/core';
import { httpResource } from '@angular/common/http';
import {
  DEFAULT_TIME_SLOTS,
  RESCHEDULE_DAY_COUNT,
  formatTime12Hour,
  isSlotInPast,
  openSlotsOn,
  parseLocalDate,
  rescheduleDates,
} from '@taskflow/domain';
import { AppointmentsApi } from '../api/appointments-api';
import { extractApiError } from '../api/extract-api-error';
import { refreshResource, safeResourceValue } from '../resource-utils';
import { ShopClock } from '../shop-clock';
import { Button } from './button';

/** The slot a booking should move to. */
export interface RescheduleSelection {
  bookingDate: string;
  bookingTime: string;
}

/**
 * Picks a new date and time for an existing booking: the shop's open days inside the booking
 * window, and the slots of the chosen day within its opening hours that have not started and
 * that the server offers for this booking (its own barber and booked length, the booking itself
 * not counted, so a service renamed or retired since does not matter). A guest proves the booking
 * with its email. Shared by the customer portal and the guest post-booking actions.
 */
@Component({
  selector: 'app-reschedule-picker',
  imports: [Button],
  template: `
    <div
      class="p-3 rounded-xl border border-white/10 bg-zinc-900/60 space-y-3 mt-1"
      role="group"
      aria-label="Choose a new date and time"
    >
      <div>
        <p class="text-xs font-bold text-zinc-500 uppercase tracking-wider mb-1.5">New date</p>
        <div class="flex flex-wrap gap-1.5">
          @for (date of dates(); track date) {
            <button
              #day
              type="button"
              class="px-2.5 py-1.5 rounded-lg text-xs border transition-all"
              [class]="
                date === selectedDate()
                  ? 'bg-accent/20 border-accent text-accent'
                  : 'border-white/10 text-zinc-300 hover:border-white/30'
              "
              [attr.aria-pressed]="date === selectedDate()"
              (click)="selectedDate.set(date)"
            >
              {{ shortDate(date) }}
            </button>
          } @empty {
            <p class="text-xs text-zinc-500">No open days in the booking window.</p>
          }
        </div>
        @if (hasMoreDates()) {
          <button type="button" appButton="secondary" class="mt-2" (click)="showMoreDates()">
            Show more dates
          </button>
        }
      </div>

      <div>
        <p class="text-xs font-bold text-zinc-500 uppercase tracking-wider mb-1.5">New time</p>
        @if (loadingSlots()) {
          <p class="text-xs text-zinc-500" role="status">Checking availability…</p>
        } @else if (slotsError()) {
          <div class="flex items-center gap-2" role="alert">
            <p class="text-xs text-rose-400">{{ slotsError() }}</p>
            <button type="button" appButton="secondary" (click)="retry()">Retry</button>
          </div>
        } @else {
          <div class="flex flex-wrap gap-1.5">
            @for (slot of slots(); track slot) {
              <button
                type="button"
                class="px-2.5 py-1.5 rounded-lg text-xs border transition-all"
                [class]="
                  slot === selectedTime()
                    ? 'bg-accent/20 border-accent text-accent'
                    : 'border-white/10 text-zinc-300 hover:border-white/30'
                "
                [attr.aria-pressed]="slot === selectedTime()"
                (click)="selectedTime.set(slot)"
              >
                {{ formatTime12Hour(slot) }}
              </button>
            } @empty {
              <p class="text-xs text-zinc-500">No free time on this day.</p>
            }
          </div>
        }
      </div>

      <div class="flex flex-wrap gap-2">
        <button type="button" appButton [disabled]="!canConfirm()" (click)="confirm()">
          {{ saving() ? 'Saving…' : 'Save new time' }}
        </button>
        <button
          type="button"
          appButton="secondary"
          [disabled]="saving()"
          (click)="cancelled.emit()"
        >
          Close
        </button>
      </div>
    </div>
  `,
})
export class ReschedulePicker {
  private readonly shopClock = inject(ShopClock);
  private readonly appointmentsApi = inject(AppointmentsApi);

  constructor() {
    const destroyRef = inject(DestroyRef);
    this.shopClock.watch(destroyRef);
    // Closing the picker (its Close button, or the host after a save) removes the control that
    // had focus, which sends a keyboard or screen-reader user back to the top of the page. Give
    // focus back to whatever opened it (the host's Reschedule button), if it is still there.
    const document = inject(DOCUMENT);
    const opener = document.activeElement;
    destroyRef.onDestroy(() =>
      queueMicrotask(() => {
        const focusLost = !document.activeElement || document.activeElement === document.body;
        if (focusLost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
      }),
    );
  }

  /** The booking to move; a guest also passes the email it was booked with. */
  readonly publicId = input.required<string>();
  readonly email = input<string | null>(null);
  /** Where the booking is now (`YYYY-MM-DD`, `HH:mm`): preselected, and no move to itself. */
  readonly currentDate = input('');
  readonly currentTime = input('');
  readonly saving = input(false);
  /**
   * Raise it to have the day's availability asked again. The host does when a save was refused:
   * the usual cause is a slot taken since the list was loaded, and without a re-check the picker
   * kept offering it.
   */
  readonly recheck = input(0);
  readonly confirmed = output<RescheduleSelection>();
  readonly cancelled = output<void>();

  /** How many days are listed; "Show more dates" raises it until the booking window ends. */
  private readonly dayCount = signal(RESCHEDULE_DAY_COUNT);
  private readonly dayButtons = viewChildren<ElementRef<HTMLButtonElement>>('day');
  private readonly injector = inject(Injector);

  protected readonly dates = computed(
    () => this.openDays(this.dayCount()),
    // `now()` is reactive to the minute tick of watch(), but the open days it yields change at
    // most once a day. Without value equality every tick would publish an equal-but-new array and
    // so re-run everything derived from it (the selection below, and its availability lookup).
    { equal: sameDays },
  );
  protected readonly hasMoreDates = computed(
    () => this.openDays(Infinity).length > this.dates().length,
  );
  /**
   * The chosen day: the one the user picked for as long as it is still open (a tick that drops
   * today's last slot, or midnight, must not silently move the booking somewhere else), otherwise
   * the day the booking is on, otherwise the first open one.
   */
  protected readonly selectedDate = linkedSignal<string[], string>({
    source: this.dates,
    computation: (dates, previous) => {
      const picked = previous?.value;
      if (picked && dates.includes(picked)) return picked;
      return dates.includes(this.currentDate()) ? this.currentDate() : (dates[0] ?? '');
    },
  });
  /**
   * The chosen slot, for as long as it is still offered on the chosen day: another day, a slot
   * that has started, or one a re-check found taken (see {@link recheck}) clears it,
   * so Save never sends a time the list no longer shows.
   */
  protected readonly selectedTime = linkedSignal<{ date: string; slots: string[] }, string>({
    source: () => ({ date: this.selectedDate(), slots: this.slots() }),
    computation: ({ date, slots }, previous) =>
      previous && previous.source.date === date && slots.includes(previous.value)
        ? previous.value
        : '',
  });

  private readonly refreshTick = signal(0);
  private readonly busyResource = httpResource<string[]>(
    () => {
      this.refreshTick();
      this.recheck();
      const publicId = this.publicId();
      const date = this.selectedDate();
      if (!publicId || !date) return undefined;
      const email = this.email();
      return email
        ? this.appointmentsApi.publicRescheduleAvailabilityRequest(publicId, email, date)
        : this.appointmentsApi.customerRescheduleAvailabilityRequest(publicId, date);
    },
    {
      defaultValue: [],
      parse: (raw) => this.appointmentsApi.parseRescheduleAvailability(raw, !!this.email()),
    },
  );
  private readonly busy = safeResourceValue(this.busyResource, []);

  protected readonly loadingSlots = this.busyResource.isLoading;
  /** The server's reason (a wrong code or email, a booking that can no longer move) or a fallback. */
  protected readonly slotsError = computed(() => {
    const error = this.busyResource.error();
    return error ? extractApiError(error, 'Availability could not be loaded.') : null;
  });

  protected readonly slots = computed(() => {
    const date = this.selectedDate();
    const current = this.currentTime().slice(0, 5);
    return openSlotsOn(
      date,
      this.shopClock.now(),
      this.shopClock.rules(),
      DEFAULT_TIME_SLOTS,
      this.busy(),
    ).filter((slot) => !(date === this.currentDate() && slot === current));
  });

  protected readonly canConfirm = computed(
    () =>
      !this.saving() &&
      this.busyResource.status() === 'resolved' &&
      !!this.selectedDate() &&
      this.slots().includes(this.selectedTime()),
  );

  protected showMoreDates(): void {
    const shown = this.dates();
    this.dayCount.update((count) => count + RESCHEDULE_DAY_COUNT);
    const firstNew = this.dates().findIndex((date) => !shown.includes(date));
    // Continue at the first added day: the button that had focus goes away with the last batch.
    afterNextRender(() => this.dayButtons()[firstNew]?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  private openDays(count: number): string[] {
    return rescheduleDates(
      this.shopClock.now(),
      this.shopClock.rules(),
      DEFAULT_TIME_SLOTS,
      count,
      this.currentDate(),
    );
  }

  protected retry(): void {
    refreshResource(this.busyResource, this.refreshTick);
  }

  protected confirm(): void {
    if (!this.canConfirm()) return;
    const bookingDate = this.selectedDate();
    const bookingTime = this.selectedTime();
    this.shopClock.tick();
    if (isSlotInPast(bookingDate, bookingTime, this.shopClock.now())) {
      this.selectedTime.set('');
      return;
    }
    this.confirmed.emit({ bookingDate, bookingTime });
  }

  protected shortDate(dateStr: string): string {
    const date = parseLocalDate(dateStr);
    return Number.isNaN(date.getTime()) ? dateStr : SHORT_DATE_FORMAT.format(date);
  }

  protected formatTime12Hour(time24: string): string {
    return formatTime12Hour(time24);
  }
}

/** Equal open-day lists (same days, same order). */
function sameDays(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((day, index) => day === b[index]);
}

const SHORT_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});
