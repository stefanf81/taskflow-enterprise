import { HttpClient } from '@angular/common/http';
import { DOCUMENT, DestroyRef, Injectable, InjectionToken, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, Subject, merge } from 'rxjs';
import { appointmentEventSchema } from '@taskflow/schemas';
import { SessionEvents } from '../../core/session-events';

export type EventSourceFactory = (url: string, init: EventSourceInit) => EventSource | null;

export const EVENT_SOURCE_FACTORY = new InjectionToken<EventSourceFactory>('EVENT_SOURCE_FACTORY', {
  factory: () => (url, init) =>
    typeof EventSource === 'undefined' ? null : new EventSource(url, init),
});

/** `EventSource.CLOSED`: the browser gave up (non-200 response, wrong content type, 401...). */
const READY_STATE_CLOSED = 2;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** How long after an action's answer the stream's event for it is still taken as its echo. */
export const OWN_ECHO_WINDOW_MS = 10_000;

/**
 * Owns the admin-only browser event stream without exposing authentication data to JavaScript.
 *
 * Resilience: when the connection drops the browser retries by itself, but an
 * `EventSource` that failed with a non-200 response (429, 502, 401...) is CLOSED
 * permanently — it never retries. This service then reconnects with exponential
 * backoff (1s, 2s, 4s ... capped at 30s) until it is closed explicitly, the
 * service is destroyed, the session ends (logout / 401 elsewhere), or the server
 * sends `evicted` (this stream was replaced because the admin opened too many tabs).
 *
 * An evicted tab does not reconnect by itself, or two tabs would keep evicting each other. It
 * sets `evicted` (the dashboard shows a notice with a Reconnect button, `resume()`) and resumes
 * on its own when the owner comes back to it (the tab becomes visible again): the tab being
 * looked at is the one that should get the live updates, and a hidden one cannot take the
 * stream back, so there is no loop.
 *
 * Events can be missed while there is no stream, so `appointmentChanges` also emits a
 * "reload everything" tick on every open but a first one that succeeds at once (the views load
 * reactively when they mount), and once per failed attempt.
 *
 * An `EventSource` cannot renew the session: once the access cookie expires, every reconnect is
 * refused. So each failed attempt also checks the session with a protected request
 * ({@link checkSession}), which the auth interceptor renews on a 401, or ends with the usual
 * "session expired" flow once the server rejects the session. This must not depend on a view
 * reloading on the tick: the appointment list only loads while it is on screen.
 */
@Injectable({ providedIn: 'root' })
export class AdminEventsService {
  private readonly eventSourceFactory = inject(EVENT_SOURCE_FACTORY);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly appointmentChangesSubject = new Subject<void>();
  private source: EventSource | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  /** True once a stream has been open in this tab: every open after it needs a catch-up. */
  private everOpened = false;
  /** True between connect() and close(): the only state in which reconnecting is allowed. */
  private wanted = false;
  /**
   * Changes this tab is making itself, by booking id (see {@link expectOwnChange}): `until` is
   * Infinity while the request is in flight, then the end of {@link OWN_ECHO_WINDOW_MS}.
   */
  private readonly ownChanges = new Map<number, { echoed: boolean; until: number }>();

  readonly connected = signal(false);
  /** The server replaced this tab's stream (too many tabs) and it is not reconnecting. */
  readonly evicted = signal(false);
  /** Emits when the appointment list should be refetched (an event, or a catch-up after reconnect). */
  readonly appointmentChanges: Observable<void> = this.appointmentChangesSubject.asObservable();

  constructor() {
    this.destroyRef.onDestroy(() => this.close());
    // A dead or ended session must never keep a reconnect loop alive.
    merge(this.sessionEvents.sessionEnded, this.sessionEvents.unauthorized)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.close());

    const document = inject(DOCUMENT);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && this.evicted()) this.resume();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    this.destroyRef.onDestroy(() =>
      document.removeEventListener('visibilitychange', onVisibilityChange),
    );
  }

  connect(): void {
    this.wanted = true;
    if (this.source || this.reconnectTimer) return;
    this.open();
  }

  /**
   * Takes the stream back after an eviction. Opening it evicts the admin's oldest other stream,
   * and its first open catches up on what this tab missed.
   */
  resume(): void {
    if (!this.evicted()) return;
    this.evicted.set(false);
    this.connect();
  }

  /**
   * Announces a change this tab is making to booking `id`. The server sends its event to every
   * open dashboard, this one included, but the action reloads what it changed when its request
   * answers: passing the echo on cost a second load of the list (and of the calendar) per click.
   * So the first event for `id` is dropped, whether it comes before the answer or within
   * {@link OWN_ECHO_WINDOW_MS} after it; a later or second one is someone else's change. Call the
   * returned function once the request has settled, with whether it succeeded (a failed change
   * sends no event). Only the first call counts.
   *
   * A request can fail after the server committed the change (a timeout, or a response lost on
   * the way back), and a failed action reloads nothing. So when the echo was dropped and the
   * request then fails, the event is passed on after all.
   */
  expectOwnChange(id: number): (succeeded: boolean) => void {
    const entry = { echoed: false, until: Infinity };
    this.ownChanges.set(id, entry);
    let settled = false;
    return (succeeded) => {
      if (settled || this.ownChanges.get(id) !== entry) return;
      settled = true;
      if (succeeded && !entry.echoed) {
        entry.until = Date.now() + OWN_ECHO_WINDOW_MS;
        return;
      }
      this.ownChanges.delete(id);
      if (!succeeded && entry.echoed) this.appointmentChangesSubject.next();
    };
  }

  close(): void {
    this.ownChanges.clear();
    this.wanted = false;
    this.evicted.set(false);
    this.reconnectAttempts = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.source) return;
    this.source.close();
    this.source = null;
    this.connected.set(false);
  }

  private open(): void {
    const source = this.eventSourceFactory('/api/v1/appointments/events', {
      withCredentials: true,
    });
    if (!source) return;

    this.source = source;
    source.onopen = () => {
      // Anything that happened while there was no stream is lost, so every open but the very
      // first catches up. Only that first one can be skipped, and only if no attempt failed before
      // it (what happened during the last wait is lost too): it rides along with
      // AppointmentStore's reactive mount load. Every later one — a reconnect, or the dashboard
      // being entered again after close() tore the stream down — finds the root-provided store
      // holding whatever it last loaded, with nothing else to refetch it.
      const shouldCatchUp = this.everOpened || this.reconnectAttempts > 0;
      this.everOpened = true;
      this.reconnectAttempts = 0;
      this.connected.set(true);
      if (shouldCatchUp) {
        this.appointmentChangesSubject.next();
      }
    };
    source.onerror = () => {
      this.connected.set(false);
      if (source.readyState === READY_STATE_CLOSED) {
        this.handleClosed(source);
      }
      // CONNECTING: the browser is already retrying on its own.
    };
    for (const eventName of ['appointment.created', 'appointment.updated', 'appointment.deleted']) {
      source.addEventListener(eventName, (event) => this.handleAppointmentEvent(event));
    }
    // The server replaced this stream (another tab of the same admin hit the connection limit).
    // Stop: the browser would otherwise reconnect after the close and evict the other tab in
    // turn, looping forever. Only the owner (resume(), or coming back to this tab) restarts it.
    source.addEventListener('evicted', () => {
      if (this.source !== source) return;
      this.close();
      this.evicted.set(true);
    });
  }

  private handleClosed(source: EventSource): void {
    if (this.source !== source) return;
    source.close();
    this.source = null;
    if (!this.wanted) return;

    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.reconnectAttempts);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.wanted) this.open();
    }, delay);
    // Keep the views fresh while the stream is down, and keep the session alive (see above).
    this.appointmentChangesSubject.next();
    this.checkSession();
  }

  /**
   * `HEAD /auth/me`, deliberately NOT a `PUBLIC_REQUEST`: its 401 goes through the auth
   * interceptor like any protected call (renewal, or the "session expired" flow). Other failures
   * (offline, 5xx) say nothing about the session and are dropped. Not in `AuthApi`, which is in
   * every guest page's bundle; this service is only in the admin chunk.
   */
  private checkSession(): void {
    this.http.head('/api/v1/auth/me').subscribe({ error: () => undefined });
  }

  private handleAppointmentEvent(event: Event): void {
    if (!(event instanceof MessageEvent) || typeof event.data !== 'string') return;
    const id = this.appointmentIdOf(event.data);
    if (id === null || this.isOwnEcho(id)) return;
    this.appointmentChangesSubject.next();
  }

  /** Whether this event is the echo of a change this tab made (and consumes it). */
  private isOwnEcho(id: number): boolean {
    const entry = this.ownChanges.get(id);
    if (!entry || entry.echoed) return false;
    if (entry.until === Infinity) {
      // Still in flight: keep the entry, so its answer knows the echo has come.
      entry.echoed = true;
      return true;
    }
    this.ownChanges.delete(id);
    return entry.until >= Date.now();
  }

  /** The booking id of a payload valid against the shared zod contract, or null. */
  private appointmentIdOf(data: string): number | null {
    try {
      const parsed = appointmentEventSchema.safeParse(JSON.parse(data));
      return parsed.success ? parsed.data.appointmentId : null;
    } catch {
      return null;
    }
  }
}
