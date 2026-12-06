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
import {
  Observable,
  asyncScheduler,
  forkJoin,
  map,
  merge,
  of,
  switchMap,
  throttleTime,
} from 'rxjs';
import { appointmentDashboardResponseSchema } from '@taskflow/schemas';
import { toLocalDateString } from '@taskflow/domain';
import { AuthState } from '../../core/auth/auth.state';
import { parseResponse } from '../../core/api/request-validation';
import { SessionEvents } from '../../core/session-events';
import { ShopClock } from '../../core/shop-clock';
import { AppointmentResponse } from '../../types/api';
import { AdminEventsService } from './admin-events.service';
import { AppointmentActions } from './appointment-actions';
import { CalendarRange, CalendarView, rangeOf, shiftDate, stepOf } from './admin-calendar';

/** The server's largest page. A week is rarely more than two. */
const PAGE_SIZE = 100;

/** The bookings of a range, and whether its pages agree on how many there are. */
interface RangeAnswer {
  appointments: AppointmentResponse[];
  /** False when a booking was added or removed between the pages: some may be missing. */
  consistent: boolean;
}

/**
 * The owner's calendar: which day or week is shown, and the bookings in it.
 *
 * It asks the server for just that range (`from`/`to` on `GET /api/v1/appointments`) and, since a
 * busy week can be longer than one page, fetches the remaining pages in parallel. Changing the
 * view, the day or calling {@link refresh} cancels a load still in flight, so a slow answer for a
 * range the owner has already left never overwrites the one they are looking at.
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

  readonly appointments = signal<readonly AppointmentResponse[]>([]);
  readonly isLoading = signal(false);
  readonly loadError = signal<string | null>(null);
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
        next: ({ appointments, consistent }) => {
          this.appointments.set(appointments);
          // A booking came or went between the pages, so one may have slipped past: load again.
          if (!consistent) this.refreshPending = true;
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
   * does, kept a multi-page week from ever finishing while a burst of events arrived (a bulk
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

  /**
   * The pages are offsets into a list that can change while they load: a booking added or removed
   * meanwhile shifts the later pages, so one booking can come twice (kept once here) or not at all
   * (the pages then disagree on the total, see {@link RangeAnswer.consistent}).
   */
  private fetchRange(from: string, to: string): Observable<RangeAnswer> {
    const page = (index: number) =>
      this.http
        .get<unknown>('/api/v1/appointments', {
          params: new HttpParams()
            .set('from', from)
            .set('to', to)
            .set('page', index)
            .set('size', PAGE_SIZE),
        })
        .pipe(
          map((raw) =>
            parseResponse(appointmentDashboardResponseSchema, raw, 'GET /api/v1/appointments'),
          ),
        );
    return page(0).pipe(
      switchMap((first) => {
        const more = Array.from({ length: Math.max(first.page.page.totalPages - 1, 0) }, (_, i) =>
          page(i + 1),
        );
        return (more.length === 0 ? of([]) : forkJoin(more)).pipe(
          map((rest) => {
            const pages = [first, ...rest];
            const byId = new Map<number, AppointmentResponse>();
            for (const response of pages) {
              for (const appointment of response.page.content) {
                if (!byId.has(appointment.id)) byId.set(appointment.id, appointment);
              }
            }
            const total = first.page.page.totalElements;
            return {
              appointments: [...byId.values()],
              consistent: rest.every((response) => response.page.page.totalElements === total),
            };
          }),
        );
      }),
    );
  }
}
