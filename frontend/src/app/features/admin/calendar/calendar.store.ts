import {
  DOCUMENT,
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, asyncScheduler, map, merge, throttleTime } from 'rxjs';
import { calendarAppointmentListSchema } from '@taskflow/schemas';
import { toLocalDateString } from '@taskflow/domain';
import { AuthState } from '../../../core/auth/auth.state';
import { parseResponse } from '../../../core/api/request-validation';
import { SessionEvents } from '../../../core/session-events';
import { ShopClock } from '../../../core/shop-clock';
import type { CalendarAppointmentResponse } from '../../../types/api';
import { AdminEventsService } from '../admin-events.service';
import { AppointmentActions } from '../appointment-actions';
import { CalendarRange, CalendarView, rangeOf, shiftDate, stepOf } from './admin-calendar';

/**
 * The owner's calendar: which day or week is shown, and the bookings in it.
 *
 * The server returns the whole range in one read (`GET /api/v1/appointments/calendar`). Changing
 * the view, the day or calling {@link refresh} cancels a load still in flight, so a slow answer
 * for a range the owner has already left never overwrites the one they are looking at.
 *
 * It lives for the whole app, but the calendar section is mounted only while open: the section
 * calls {@link show} while mounted, and the store follows the event stream and the owner's own
 * actions itself, reloading at once while the calendar is on screen and once when it is next shown
 * otherwise (like `AppointmentStore`).
 */
@Injectable({ providedIn: 'root' })
export class CalendarStore {
  private readonly http = inject(HttpClient);
  private readonly authState = inject(AuthState);
  private readonly shopClock = inject(ShopClock);
  private readonly document = inject(DOCUMENT);

  /** Whether the owner left today (by date or arrows); until then the calendar follows today. */
  private followsToday = true;

  readonly view = signal<CalendarView>('day');
  /**
   * Any date inside what is shown: the day itself, or a day of the week. `YYYY-MM-DD`.
   *
   * Until the owner moves it, it is today in the shop's time zone, so it is corrected once the
   * shop's zone is known (before that, the browser's date stands in) and moves on at midnight.
   */
  readonly anchor = linkedSignal<string, string>({
    source: () => toLocalDateString(this.shopClock.now()),
    computation: (today, previous) => (previous && !this.followsToday ? previous.value : today),
  });
  readonly range = computed<CalendarRange>(() => rangeOf(this.view(), this.anchor()));

  readonly appointments = signal<readonly CalendarAppointmentResponse[]>([]);
  readonly isLoading = signal(false);
  readonly loadError = signal<string | null>(null);
  private readonly loadedRange = signal<CalendarRange | null>(null);
  /** Whether {@link appointments} covers the range shown (a day of the loaded week, too). */
  readonly rangeLoaded = computed(() => {
    const loaded = this.loadedRange();
    const { from, to } = this.range();
    return loaded !== null && loaded.from <= from && loaded.to >= to;
  });
  private readonly reloadTick = signal(0);
  /** A change arrived while a load was running: load once more when it has settled. */
  private refreshPending = false;
  /** Set by the first {@link show}: nothing loads before the calendar has been opened. */
  private readonly wanted = signal(false);
  /** The calendar section is mounted. */
  private shown = false;
  /** Bookings changed while the calendar was closed or the tab hidden. */
  private stale = false;

  constructor() {
    effect((onCleanup) => {
      if (!this.wanted()) return;
      if (!this.authState.isLoggedIn() || this.authState.role() !== 'ROLE_ADMIN') return;
      const { from, to } = this.range();
      this.reloadTick();
      untracked(() => {
        // This load starts after every change seen so far, so it answers a pending refresh too.
        this.refreshPending = false;
        this.isLoading.set(true);
        this.loadError.set(null);
      });
      const subscription = this.fetchRange(from, to).subscribe({
        next: (appointments) => {
          this.appointments.set(appointments);
          this.loadedRange.set({ from, to });
          this.settle();
        },
        // The rows already shown stay: a failed refresh is not an empty day.
        error: () => {
          this.loadError.set('Could not load the calendar. Please retry.');
          this.settle();
        },
      });
      onCleanup(() => subscription.unsubscribe());
    });

    const sessionEvents = inject(SessionEvents);
    merge(sessionEvents.sessionEnded, sessionEvents.unauthorized)
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => {
        this.refreshPending = false;
        this.stale = false;
        // The next admin loads the calendar when they open it.
        if (!this.shown) this.wanted.set(false);
        this.appointments.set([]);
        this.loadedRange.set(null);
        this.loadError.set(null);
        this.isLoading.set(false);
        // The next admin starts where a fresh page would: today's day view, following today.
        this.view.set('day');
        this.goToToday();
      });

    // A booking changed somewhere (a customer booked, another tab approved).
    inject(AdminEventsService)
      .appointmentChanges.pipe(
        throttleTime(300, asyncScheduler, { leading: true, trailing: true }),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.changedElsewhere());
    // The owner approved, denied or cancelled a booking here (the calendar or the list).
    inject(AppointmentActions)
      .changed.pipe(takeUntilDestroyed())
      .subscribe(() => this.changedHere());
  }

  /**
   * Called by the calendar section while it is mounted: loads the range the first time, and
   * catches up on changes made while it was closed or while the tab was hidden.
   */
  show(owner: DestroyRef): void {
    if (!this.wanted()) {
      // The first load is coming anyway, with everything that happened so far.
      this.wanted.set(true);
      this.stale = false;
    }
    this.shown = true;
    this.catchUp();
    const onVisibilityChange = () => this.catchUp();
    this.document.addEventListener('visibilitychange', onVisibilityChange);
    owner.onDestroy(() => {
      this.shown = false;
      this.document.removeEventListener('visibilitychange', onVisibilityChange);
    });
  }

  private changedHere(): void {
    if (this.onScreen()) this.refresh();
    else this.stale = true;
  }

  private changedElsewhere(): void {
    if (this.onScreen()) this.refreshWhenIdle();
    else this.stale = true;
  }

  private onScreen(): boolean {
    return this.shown && this.document.visibilityState !== 'hidden';
  }

  private catchUp(): void {
    if (!this.stale || !this.onScreen()) return;
    this.stale = false;
    this.refreshWhenIdle();
  }

  /**
   * Reloads the shown range now; a load already in flight is restarted. For the owner's own
   * actions and the retry button, whose answer must not be an older one.
   */
  refresh(): void {
    this.reloadTick.update((n) => n + 1);
  }

  /**
   * Reloads for a change made elsewhere (the event stream): at once when nothing is loading,
   * otherwise once the running load has settled. Restarting it on every event, as `refresh()`
   * does, can keep a busy week from ever finishing while a burst of events arrives (a bulk
   * approve, time off cancelling many bookings). Any number of calls during one load cost one
   * extra load, like `AppointmentStore.refreshWhenIdle()`.
   */
  refreshWhenIdle(): void {
    if (this.isLoading()) {
      this.refreshPending = true;
      return;
    }
    this.refresh();
  }

  private settle(): void {
    this.isLoading.set(false);
    if (this.refreshPending) {
      this.refreshPending = false;
      this.refresh();
    }
  }

  setView(view: CalendarView): void {
    this.view.set(view);
  }

  goTo(date: string): void {
    if (!date) return;
    this.followsToday = false;
    this.anchor.set(date);
  }

  goToToday(): void {
    this.followsToday = true;
    this.anchor.set(toLocalDateString(this.shopClock.now()));
  }

  step(direction: 1 | -1): void {
    this.followsToday = false;
    this.anchor.update((date) => shiftDate(date, direction * stepOf(this.view())));
  }

  private fetchRange(from: string, to: string): Observable<CalendarAppointmentResponse[]> {
    const url = '/api/v1/appointments/calendar';
    const params = new HttpParams().set('from', from).set('to', to);
    return this.http
      .get<unknown>(url, { params })
      .pipe(map((raw) => parseResponse(calendarAppointmentListSchema, raw, `GET ${url}`)));
  }
}
