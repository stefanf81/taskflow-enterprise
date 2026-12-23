import {
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  hoursOn,
  isSlotInPast,
  isoWeekday,
  parseLocalDate,
  toLocalDateString,
} from '@taskflow/domain';
import { ShopClock } from '../../../core/shop-clock';
import { formatLocalDate, formatTime12Hour } from '../../../core/time-utils';
import { Alert } from '../../../core/ui/alert';
import { Button } from '../../../core/ui/button';
import { EmptyState } from '../../../core/ui/empty-state';
import { Icon } from '../../../core/ui/icon';
import { StatusBadge } from '../../../core/ui/status-badge';
import { xIcon } from '../../../core/ui/icons/x';
import { chevronLeftIcon } from '../../../core/ui/icons/chevron-left';
import { chevronRightIcon } from '../../../core/ui/icons/chevron-right';
import { SegmentedControl, SegmentOption } from '../../../core/ui/segmented-control';
import type { CalendarAppointmentResponse } from '../../../types/api';
import { AppointmentActions } from '../appointment-actions';
import {
  CalendarRow,
  CalendarView,
  buildGrid,
  calendarHours,
  datesOf,
  hourLabel,
} from './admin-calendar';
import { BarberStore } from '../barber.store';
import { CalendarStore } from './calendar.store';

const ALL_BARBERS = '';
const DAY_TITLE = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});
const SHORT_DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short' });

/** A column header of the grid. */
interface CalendarColumn {
  key: string;
  label: string;
  /** Second line: the date number in the week view. */
  detail: string;
  today: boolean;
  /** The shop is closed that day (week view). */
  closed: boolean;
}

/**
 * Owner dashboard · calendar. A day with one column per barber, or a week with one column per day
 * (optionally of a single barber), a row per hour. Only bookings that hold a slot are drawn:
 * pending ones in amber until the owner approves them, approved ones in green.
 */
@Component({
  selector: 'app-admin-calendar-tab',
  imports: [Alert, Button, EmptyState, Icon, SegmentedControl, StatusBadge],
  templateUrl: './admin-calendar-tab.html',
})
export class AdminCalendarTab {
  private readonly store = inject(CalendarStore);
  private readonly barberStore = inject(BarberStore);
  private readonly shopClock = inject(ShopClock);
  private readonly actions = inject(AppointmentActions);

  protected readonly view = this.store.view;
  protected readonly anchor = this.store.anchor;
  protected readonly isLoading = this.store.isLoading;
  protected readonly loadError = this.store.loadError;
  protected readonly rangeLoaded = this.store.rangeLoaded;
  protected readonly icons = { previous: chevronLeftIcon, next: chevronRightIcon, close: xIcon };
  protected readonly views: readonly SegmentOption<CalendarView>[] = [
    { value: 'day', label: 'Day' },
    { value: 'week', label: 'Week' },
  ];
  protected readonly allBarbers = ALL_BARBERS;
  protected readonly barberFilter = signal(ALL_BARBERS);

  private readonly today = computed(() => toLocalDateString(this.shopClock.now()));
  protected readonly rosterLoading = this.barberStore.barbersLoading;
  protected readonly rosterError = this.barberStore.barbersError;

  /**
   * The loaded bookings that fall in the range on screen. The store keeps the previous range's rows
   * until the new ones arrive: without this, Tuesday's bookings stood under Wednesday's title.
   */
  private readonly inRange = computed(() => {
    const { from, to } = this.store.range();
    return this.store
      .appointments()
      .filter(({ bookingDate }) => bookingDate >= from && bookingDate <= to);
  });
  /**
   * The roster, plus any barber that only appears in a booking that holds a slot (left the shop
   * since). A denied or cancelled booking is not drawn, so it adds no column and no filter entry.
   */
  protected readonly barberNames = computed(() => {
    const names = new Set(this.barberStore.barbers().map((barber) => barber.name));
    for (const appointment of this.inRange()) {
      names.add(appointment.barberName);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  });

  /** The week view's barber filter, or all barbers once the chosen one is no longer listed. */
  protected readonly activeBarber = computed(() => {
    const filter = this.barberFilter();
    return filter !== ALL_BARBERS && this.barberNames().includes(filter) ? filter : ALL_BARBERS;
  });

  /** Bookings that hold a slot, in the barber filter (week view). */
  private readonly shown = computed(() => {
    const filter = this.view() === 'week' ? this.activeBarber() : ALL_BARBERS;
    const appointments = this.inRange();
    return filter === ALL_BARBERS
      ? appointments
      : appointments.filter((appointment) => appointment.barberName === filter);
  });

  /** The booking whose details are open (by id, so it follows the booking through a reload). */
  protected readonly selectedId = signal<number | null>(null);
  protected readonly selected = computed(
    () => this.shown().find((appointment) => appointment.id === this.selectedId()) ?? null,
  );
  protected readonly pendingIds = this.actions.pendingIds;

  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  /** The booking button that opened the panel: focus goes back to it when the panel closes. */
  private panelOpener: HTMLElement | null = null;

  protected readonly title = computed(() => {
    const { from, to } = this.store.range();
    if (this.view() === 'day') return DAY_TITLE.format(parseLocalDate(from));
    const end = parseLocalDate(to);
    return `${SHORT_DATE.format(parseLocalDate(from))} – ${SHORT_DATE.format(end)}, ${end.getFullYear()}`;
  });

  protected readonly columns = computed<CalendarColumn[]>(() => {
    if (this.view() === 'day') {
      return this.barberNames().map((name) => ({
        key: name,
        label: name,
        detail: '',
        today: false,
        closed: false,
      }));
    }
    const rules = this.shopClock.rules();
    return datesOf(this.store.range()).map((date) => {
      const day = parseLocalDate(date);
      return {
        key: date,
        label: WEEKDAY.format(day),
        detail: String(day.getDate()),
        today: date === this.today(),
        closed: hoursOn(rules, isoWeekday(day)) === undefined,
      };
    });
  });

  protected readonly rows = computed<CalendarRow[]>(() => {
    const day = this.view() === 'day';
    const hours = calendarHours(this.shopClock.rules(), datesOf(this.store.range()), this.shown());
    return buildGrid(
      this.shown(),
      this.columns().map((column) => column.key),
      day ? (appointment) => appointment.barberName : (appointment) => appointment.bookingDate,
      hours,
    );
  });

  protected readonly bookingCount = computed(() =>
    this.rows().reduce((sum, row) => sum + row.cells.reduce((n, cell) => n + cell.length, 0), 0),
  );

  /** A day view on a day the shop is closed says so (any booking left from before is still shown). */
  protected readonly closedNotice = computed(() => {
    if (this.view() !== 'day') return null;
    const date = parseLocalDate(this.anchor());
    return hoursOn(this.shopClock.rules(), isoWeekday(date)) === undefined
      ? 'The shop is closed on this day.'
      : null;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    this.shopClock.watch(destroyRef);
    // Loads the range, and catches up on bookings changed while the section was closed.
    this.store.show(destroyRef);

    // The panel closes by its Close button, or when its booking leaves the calendar (denied,
    // cancelled, filtered out, another day shown). Either way the control that had focus is gone:
    // give focus back to the booking that opened it, or to the calendar's heading when that
    // booking is gone too. The booking is forgotten as well, or its panel would open again by
    // itself once it is back on screen (the owner returns to that day).
    let panelWasOpen = false;
    effect(() => {
      const open = this.selected() !== null;
      untracked(() => {
        if (panelWasOpen && !open) {
          this.selectedId.set(null);
          this.afterRender(() => this.restoreFocus());
        }
        panelWasOpen = open;
      });
    });
  }

  private afterRender(callback: () => void): void {
    afterNextRender(callback, { injector: this.injector });
  }

  private restoreFocus(): void {
    const active = this.document.activeElement;
    if (active && active !== this.document.body) return; // focus is somewhere on purpose
    const target =
      this.panelOpener?.isConnected === true
        ? this.panelOpener
        : this.host.querySelector<HTMLElement>('#calendar-heading');
    target?.focus();
  }

  protected select(appointment: CalendarAppointmentResponse, event: Event): void {
    const opening = this.selectedId() !== appointment.id;
    this.selectedId.set(opening ? appointment.id : null);
    if (!opening) return;
    // The panel opens above the grid: take focus there, so a keyboard or screen-reader user
    // learns it opened (Close brings them back to this booking).
    this.panelOpener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.afterRender(() =>
      this.host.querySelector<HTMLElement>('#calendar-panel-heading')?.focus(),
    );
  }

  protected closeDetails(): void {
    this.selectedId.set(null);
  }

  /** Pending and not started yet: the server refuses to approve a booking that has. */
  protected canApprove(appointment: CalendarAppointmentResponse): boolean {
    const { status, bookingDate, bookingTime } = appointment;
    return status === 'PENDING' && !isSlotInPast(bookingDate, bookingTime, this.shopClock.now());
  }

  protected approve(id: number): void {
    this.actions.approve(id);
  }

  protected deny(appointment: CalendarAppointmentResponse): void {
    this.actions.deny(appointment);
  }

  protected cancel(appointment: CalendarAppointmentResponse): void {
    this.actions.cancel(appointment);
  }

  protected date(date: string): string {
    return formatLocalDate(date);
  }

  protected setView(view: CalendarView): void {
    this.store.setView(view);
  }

  protected step(direction: 1 | -1): void {
    this.store.step(direction);
  }

  protected goToToday(): void {
    this.store.goToToday();
  }

  protected goTo(date: string): void {
    this.store.goTo(date);
  }

  protected retry(): void {
    this.store.refresh();
  }

  protected retryRoster(): void {
    this.barberStore.loadBarbers();
  }

  /** The week view's day columns open that day in the day view. */
  protected openDay(date: string): void {
    this.store.goTo(date);
    this.store.setView('day');
  }

  protected setBarber(name: string): void {
    this.barberFilter.set(name);
  }

  protected hourLabel(hour: number): string {
    return hourLabel(hour);
  }

  /** `10:00 AM – 11:00 AM`: how long the barber is busy, not only when it starts. */
  protected timeRange(appointment: CalendarAppointmentResponse): string {
    return `${formatTime12Hour(appointment.bookingTime)} – ${formatTime12Hour(appointment.bookingEndTime)}`;
  }
}
