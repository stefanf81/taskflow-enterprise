import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  AdminEventsService,
  EVENT_SOURCE_FACTORY,
  EventSourceFactory,
  OWN_ECHO_WINDOW_MS,
} from './admin-events.service';
import { authInterceptor } from '../../core/auth/auth.interceptor';
import { AuthState, SESSION_EXPIRED_MESSAGE } from '../../core/auth/auth.state';
import { SessionEvents } from '../../core/session-events';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = FakeEventSource.CONNECTING;
  readonly listeners = new Map<string, EventListener[]>();
  readonly close = vi.fn(() => {
    this.readyState = FakeEventSource.CLOSED;
  });

  addEventListener(type: string, listener: EventListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data }));
    }
  }

  /** Simulates the connection being established. */
  open(): void {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }

  /** The browser gave up for good (e.g. a 429/502/401 response): readyState CLOSED. */
  failPermanently(): void {
    this.readyState = FakeEventSource.CLOSED;
    this.onerror?.();
  }

  /** A transient drop the browser retries by itself: readyState CONNECTING. */
  dropTransiently(): void {
    this.readyState = FakeEventSource.CONNECTING;
    this.onerror?.();
  }
}

describe('AdminEventsService', () => {
  let service: AdminEventsService;
  let sources: FakeEventSource[];
  let factory: ReturnType<typeof vi.fn<EventSourceFactory>>;
  let httpTesting: HttpTestingController;
  /** The session checks sent so far (and not yet answered). */
  const sessionChecks = () =>
    httpTesting.match((req) => req.method === 'HEAD' && req.url === '/api/v1/auth/me');
  const source = (index = 0): FakeEventSource => sources[index] as FakeEventSource;

  beforeEach(() => {
    vi.useFakeTimers();
    sources = [];
    factory = vi.fn<EventSourceFactory>(() => {
      const next = new FakeEventSource();
      sources.push(next);
      return next as unknown as EventSource;
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: EVENT_SOURCE_FACTORY, useValue: factory },
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    });
    httpTesting = TestBed.inject(HttpTestingController);
    service = TestBed.inject(AdminEventsService);
  });

  afterEach(() => {
    service.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens a same-origin cookie-authenticated stream once', () => {
    service.connect();
    service.connect();

    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith('/api/v1/appointments/events', {
      withCredentials: true,
    });
  });

  it('emits only valid appointment events', () => {
    const reload = vi.fn();
    service.appointmentChanges.subscribe(reload);
    service.connect();

    source().emit('appointment.created', 'not-json');
    source().emit(
      'appointment.created',
      JSON.stringify({ type: 'CREATED', appointmentId: 42, occurredAt: '2026-08-06T12:00:00Z' }),
    );

    expect(reload).toHaveBeenCalledTimes(1);
  });

  describe("this tab's own changes", () => {
    let reload: ReturnType<typeof vi.fn<() => void>>;
    const changed = (appointmentId: number) =>
      source().emit(
        'appointment.updated',
        JSON.stringify({ type: 'UPDATED', appointmentId, occurredAt: '2026-08-06T12:00:00Z' }),
      );

    beforeEach(() => {
      reload = vi.fn<() => void>();
      service.appointmentChanges.subscribe(reload);
      service.connect();
      source().open();
    });

    it('drops the echo that arrives while the request is still in flight', () => {
      const settle = service.expectOwnChange(7);
      changed(7);
      settle(true);
      expect(reload).not.toHaveBeenCalled();

      // A second event is somebody else's change.
      changed(7);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('drops the echo that arrives after the answer, within the window', () => {
      service.expectOwnChange(8)(true);
      vi.advanceTimersByTime(OWN_ECHO_WINDOW_MS);
      changed(8);
      expect(reload).not.toHaveBeenCalled();

      changed(8);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('passes the event on once the window has passed', () => {
      service.expectOwnChange(9)(true);
      vi.advanceTimersByTime(OWN_ECHO_WINDOW_MS + 1);
      changed(9);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('passes the event on after a failed change, and for other bookings', () => {
      service.expectOwnChange(10)(false);
      changed(10);
      service.expectOwnChange(11);
      changed(12);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('passes the echo on when the request fails after it arrived (committed, answer lost)', () => {
      const settle = service.expectOwnChange(15);
      changed(15);
      expect(reload).not.toHaveBeenCalled();

      settle(false);
      expect(reload).toHaveBeenCalledTimes(1);

      // The echo was passed on once: a later event is someone else's change, as usual.
      changed(15);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('counts only the first settle', () => {
      const settle = service.expectOwnChange(13);
      settle(true);
      settle(false);
      changed(13);
      expect(reload).not.toHaveBeenCalled();
    });

    it('forgets the expected echoes when the stream is closed', () => {
      service.expectOwnChange(14)(true);
      service.close();
      service.connect();
      source(1).open();
      reload.mockClear();
      changed(14);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  it('closes the stream and clears connected state', () => {
    service.connect();
    source().open();
    expect(service.connected()).toBe(true);

    service.close();

    expect(source().close).toHaveBeenCalledOnce();
    expect(service.connected()).toBe(false);
  });

  describe('reconnect (FE-6)', () => {
    it('skips reload on initial open and asks for a full reload after transient or permanent reconnects', () => {
      const reload = vi.fn();
      service.appointmentChanges.subscribe(reload);
      service.connect();

      source().open();
      expect(reload).not.toHaveBeenCalled();

      source().dropTransiently();
      source().open();
      expect(reload).toHaveBeenCalledTimes(1);

      source().failPermanently();
      reload.mockClear();
      vi.advanceTimersByTime(1_000);
      source(1).open();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(service.connected()).toBe(true);
    });

    it('catches up on a first open that needed more than one attempt', () => {
      const reload = vi.fn();
      service.appointmentChanges.subscribe(reload);
      service.connect();
      source(0).failPermanently();
      vi.advanceTimersByTime(1_000);
      reload.mockClear(); // the failed attempt has asked for one of its own

      source(1).open();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('asks for a full reload when the dashboard is entered again after close()', () => {
      // Leaving the dashboard closes the stream; the root-provided store keeps what it loaded and
      // nothing else refetches it, so whatever happened while there was no stream is only picked
      // up by the catch-up on this second open.
      const reload = vi.fn();
      service.appointmentChanges.subscribe(reload);

      service.connect();
      source(0).open();
      expect(reload).not.toHaveBeenCalled();

      service.close();
      service.connect();
      source(1).open();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(service.connected()).toBe(true);
    });

    it('reconnects after a permanent failure with exponential backoff capped at 30s', () => {
      service.connect();
      expect(factory).toHaveBeenCalledTimes(1);

      source(0).failPermanently();
      expect(service.connected()).toBe(false);
      vi.advanceTimersByTime(999);
      expect(factory).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(factory).toHaveBeenCalledTimes(2); // after 1s

      source(1).failPermanently();
      vi.advanceTimersByTime(1_999);
      expect(factory).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);
      expect(factory).toHaveBeenCalledTimes(3); // after 2s

      source(2).failPermanently();
      vi.advanceTimersByTime(4_000);
      expect(factory).toHaveBeenCalledTimes(4); // after 4s

      for (const attempt of [3, 4, 5]) {
        source(attempt).failPermanently();
        vi.advanceTimersByTime(30_000);
        expect(factory).toHaveBeenCalledTimes(attempt + 2);
      }
      // 8s, 16s, 32s -> capped: never waits longer than 30s.
      source(6).failPermanently();
      vi.advanceTimersByTime(29_999);
      expect(factory).toHaveBeenCalledTimes(7);
      vi.advanceTimersByTime(1);
      expect(factory).toHaveBeenCalledTimes(8);
    });

    it('resets the backoff once a connection succeeds', () => {
      service.connect();
      source(0).failPermanently();
      vi.advanceTimersByTime(1_000);
      source(1).failPermanently();
      vi.advanceTimersByTime(2_000);
      source(2).open();

      source(2).failPermanently();
      vi.advanceTimersByTime(1_000);

      expect(factory).toHaveBeenCalledTimes(4);
    });

    it('does not interfere while the browser is retrying a transient drop itself', () => {
      service.connect();

      source().dropTransiently();
      vi.advanceTimersByTime(60_000);

      expect(factory).toHaveBeenCalledTimes(1);
      expect(service.connected()).toBe(false);
    });

    it('asks for a reload and checks the session at each failed attempt', () => {
      const reload = vi.fn();
      service.appointmentChanges.subscribe(reload);
      service.connect();
      source().open();

      source().failPermanently();
      expect(reload).toHaveBeenCalledTimes(1);
      const [check] = sessionChecks();
      expect(check?.request.method).toBe('HEAD');
      // A failure that says nothing about the session (offline, 5xx) is dropped.
      check?.flush(null, { status: 502, statusText: 'Bad Gateway' });

      vi.advanceTimersByTime(1_000);
      source(1).failPermanently();
      expect(sessionChecks()).toHaveLength(1);
    });

    it('checks the session on neither an open nor a transient drop', () => {
      service.connect();
      source().open();
      source().dropTransiently();
      source().open();

      expect(sessionChecks()).toHaveLength(0);
    });

    describe('once the access cookie has expired', () => {
      let authState: AuthState;

      beforeEach(() => {
        document.cookie = 'taskflow_session=1; path=/';
        vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
        authState = TestBed.inject(AuthState);
        authState.applyRole('ROLE_ADMIN', 'admin');
        service.connect();
      });

      afterEach(() => {
        document.cookie = 'taskflow_session=; max-age=0; path=/';
      });

      it('renews the session, wherever the owner is on the dashboard', () => {
        source().failPermanently();
        sessionChecks()[0]?.flush(null, { status: 401, statusText: 'Unauthorized' });
        httpTesting
          .expectOne('/api/v1/auth/refresh')
          .flush({ username: 'admin', role: 'ROLE_ADMIN', emailVerified: true });
        sessionChecks()[0]?.flush(null);

        expect(authState.isLoggedIn()).toBe(true);
        vi.advanceTimersByTime(1_000);
        expect(sources).toHaveLength(2);
      });

      it('ends a session the server rejected, and stops reconnecting', () => {
        source().failPermanently();
        sessionChecks()[0]?.flush(null, { status: 401, statusText: 'Unauthorized' });
        httpTesting
          .expectOne('/api/v1/auth/refresh')
          .flush(null, { status: 401, statusText: 'Unauthorized' });

        expect(authState.sessionNotice()).toBe(SESSION_EXPIRED_MESSAGE);
        vi.advanceTimersByTime(60_000);
        expect(sources).toHaveLength(1);
      });
    });

    it('stops reconnecting once closed', () => {
      service.connect();
      source().failPermanently();

      service.close();
      vi.advanceTimersByTime(120_000);

      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('stops for good when the server evicts the stream (too many tabs)', () => {
      service.connect();
      source().open();

      source().emit('evicted', 'connection-limit');
      // the browser would auto-reconnect after the close; the client must not, or tabs loop
      source().dropTransiently();
      vi.advanceTimersByTime(60_000);

      expect(source().close).toHaveBeenCalled();
      expect(factory).toHaveBeenCalledTimes(1);
      expect(service.connected()).toBe(false);
    });

    describe('after an eviction', () => {
      let visibility: DocumentVisibilityState;

      beforeEach(() => {
        visibility = 'hidden';
        vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
        service.connect();
        source().open();
        source().emit('evicted', 'connection-limit');
      });

      const showTab = (state: DocumentVisibilityState) => {
        visibility = state;
        document.dispatchEvent(new Event('visibilitychange'));
      };

      it('reports that the tab is no longer live', () => {
        expect(service.evicted()).toBe(true);
        expect(service.connected()).toBe(false);
      });

      it('takes the stream back on resume() and catches up on what it missed', () => {
        const changes = vi.fn();
        service.appointmentChanges.subscribe(changes);

        service.resume();
        expect(service.evicted()).toBe(false);
        expect(factory).toHaveBeenCalledTimes(2);

        source(1).open();
        expect(service.connected()).toBe(true);
        expect(changes).toHaveBeenCalledTimes(1);
      });

      it('resumes by itself when the owner comes back to the tab', () => {
        showTab('visible');

        expect(service.evicted()).toBe(false);
        expect(factory).toHaveBeenCalledTimes(2);
      });

      it('does not reconnect while the tab stays hidden', () => {
        showTab('hidden');
        vi.advanceTimersByTime(60_000);

        expect(service.evicted()).toBe(true);
        expect(factory).toHaveBeenCalledTimes(1);
      });

      it('forgets the eviction once closed, so returning to the tab reconnects nothing', () => {
        service.close();
        expect(service.evicted()).toBe(false);

        showTab('visible');
        expect(factory).toHaveBeenCalledTimes(1);
      });
    });

    it('does not reconnect a stream that was not evicted when the tab becomes visible', () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      service.connect();
      source().open();

      document.dispatchEvent(new Event('visibilitychange'));
      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('stops reconnecting when the session ends (logout)', () => {
      service.connect();
      source().failPermanently();

      TestBed.inject(SessionEvents).notifySessionEnded();
      vi.advanceTimersByTime(120_000);

      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('stops reconnecting on a 401 elsewhere in the app', () => {
      service.connect();
      source().failPermanently();

      TestBed.inject(SessionEvents).notifyUnauthorized();
      vi.advanceTimersByTime(120_000);

      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('can be connected again after being closed', () => {
      service.connect();
      service.close();

      service.connect();

      expect(factory).toHaveBeenCalledTimes(2);
    });

    it('stops reconnecting when the service is destroyed', () => {
      service.connect();
      source().failPermanently();

      TestBed.resetTestingModule();
      vi.advanceTimersByTime(120_000);

      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('does nothing when EventSource is unavailable', () => {
      factory.mockReturnValue(null);

      service.connect();
      vi.advanceTimersByTime(60_000);

      expect(factory).toHaveBeenCalledTimes(1);
      expect(service.connected()).toBe(false);
    });
  });
});
