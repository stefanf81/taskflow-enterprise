import { DestroyRef, EnvironmentInjector, createEnvironmentInjector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthState } from '../../core/auth/auth.state';
import { SessionEvents } from '../../core/session-events';
import { ShopClock } from '../../core/shop-clock';
import { AppointmentDashboardResponse, AppointmentResponse } from '../../types/api';
import { AdminEventsService } from './admin-events.service';
import { AppointmentActions } from './appointment-actions';
import { CalendarStore } from './calendar.store';

const item = (id: number, date = '2026-11-24'): AppointmentResponse => ({
  id,
  publicId: `p${id}`,
  customerName: `C${id}`,
  customerEmail: 'c@example.com',
  customerPhone: '1',
  barberName: 'Alex',
  bookingDate: date,
  bookingTime: '10:00',
  serviceType: 'Cut',
  status: 'PENDING',
  createdAt: '',
  updatedAt: '',
});

const dashboard = (
  content: AppointmentResponse[],
  number = 0,
  totalPages = 1,
  totalElements = content.length,
): AppointmentDashboardResponse => ({
  page: { content, page: { number, size: 100, totalElements, totalPages } },
  stats: {
    total: 0,
    pending: 0,
    approved: 0,
    denied: 0,
    overdue: 0,
    progress: 0,
    approvedRevenue: 0,
  },
});

describe('CalendarStore', () => {
  let store: CalendarStore;
  let http: HttpTestingController;
  /** The shop's wall clock (its local components are the shop's date and time). */
  let shopNow: ReturnType<typeof signal<Date>>;
  let streamChanges: Subject<void>;
  let ownChanges: Subject<void>;
  /** The calendar section, mounted while this injector lives. */
  let section: EnvironmentInjector;
  const open = () => {
    section = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    store.show(section.get(DestroyRef));
  };
  const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const requests = () => http.match((r) => r.url === '/api/v1/appointments' && r.method === 'GET');
  const only = () => {
    const found = requests();
    expect(found).toHaveLength(1);
    return found[0] as TestRequest;
  };

  beforeEach(() => {
    shopNow = signal(new Date(2026, 10, 24, 12));
    streamChanges = new Subject<void>();
    ownChanges = new Subject<void>();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ShopClock, useValue: { now: () => shopNow() } },
        { provide: AdminEventsService, useValue: { appointmentChanges: streamChanges } },
        { provide: AppointmentActions, useValue: { changed: ownChanges } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'admin');
    store = TestBed.inject(CalendarStore);
    store.goTo('2026-11-24');
    open();
  });

  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it('loads just the shown day and keeps it', () => {
    TestBed.tick();
    const req = only();
    expect(req.request.params.get('from')).toBe('2026-11-24');
    expect(req.request.params.get('to')).toBe('2026-11-24');
    expect(req.request.params.get('size')).toBe('100');
    expect(store.isLoading()).toBe(true);
    req.flush(dashboard([item(1)]));

    expect(store.appointments().map((a) => a.id)).toEqual([1]);
    expect(store.isLoading()).toBe(false);
    expect(store.loadError()).toBeNull();
  });

  it('asks for the Monday-to-Sunday week in the week view and steps by seven days', () => {
    TestBed.tick();
    only().flush(dashboard([]));

    store.setView('week');
    TestBed.tick();
    let req = only();
    expect([req.request.params.get('from'), req.request.params.get('to')]).toEqual([
      '2026-11-23',
      '2026-11-29',
    ]);
    req.flush(dashboard([]));

    store.step(1);
    TestBed.tick();
    req = only();
    expect([req.request.params.get('from'), req.request.params.get('to')]).toEqual([
      '2026-11-30',
      '2026-12-06',
    ]);
    req.flush(dashboard([]));
  });

  it('fetches the remaining pages of a busy range and joins them', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)], 0, 3));

    const rest = requests();
    expect(rest.map((r) => r.request.params.get('page')).sort()).toEqual(['1', '2']);
    rest.forEach((r) => r.flush(dashboard([item(Number(r.request.params.get('page')) + 10)])));

    expect(store.appointments().map((a) => a.id)).toEqual([1, 11, 12]);
    expect(store.isLoading()).toBe(false);
    // The pages agree on the total: nothing slipped past, so no second load.
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('keeps a booking once when a booking added meanwhile shifts it onto the next page, and reloads', () => {
    TestBed.tick();
    // Page 0 was read with three bookings in the range; a fourth arrived before page 1 was read,
    // pushing booking 2 (last on page 0) onto page 1 as well.
    only().flush(dashboard([item(3), item(2)], 0, 2, 3));
    only().flush(dashboard([item(2), item(1)], 1, 2, 4));

    expect(store.appointments().map((a) => a.id)).toEqual([3, 2, 1]);
    // The totals disagree, so a booking may be missing: one more load.
    TestBed.tick();
    only().flush(dashboard([item(4), item(3), item(2), item(1)], 0, 1));
    expect(store.appointments().map((a) => a.id)).toEqual([4, 3, 2, 1]);
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('drops the answer for a range the owner has already left', () => {
    TestBed.tick();
    const stale = only();

    store.step(1);
    TestBed.tick();
    expect(stale.cancelled).toBe(true);
    only().flush(dashboard([item(2, '2026-11-25')]));

    expect(store.appointments().map((a) => a.id)).toEqual([2]);
  });

  it('keeps the shown bookings and offers a retry when a reload fails', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    store.refresh();
    TestBed.tick();
    only().flush(null, { status: 500, statusText: 'Server Error' });

    expect(store.loadError()).toBe('Could not load the calendar. Please retry.');
    expect(store.appointments().map((a) => a.id)).toEqual([1]);
    expect(store.isLoading()).toBe(false);

    store.refresh();
    TestBed.tick();
    only().flush(dashboard([item(1), item(3)]));
    expect(store.loadError()).toBeNull();
    expect(store.appointments()).toHaveLength(2);
  });

  it('lets a running load finish on server events and then loads once more', () => {
    TestBed.tick();
    const running = only();

    // A burst of events while the (multi-page) load runs: none of them cancels it.
    store.refreshWhenIdle();
    store.refreshWhenIdle();
    store.refreshWhenIdle();
    TestBed.tick();
    expect(running.cancelled).toBe(false);
    expect(requests()).toHaveLength(0); // no second request beside the running one

    running.flush(dashboard([item(1)]));
    expect(store.appointments().map((a) => a.id)).toEqual([1]);

    // One follow-up load for the whole burst.
    TestBed.tick();
    only().flush(dashboard([item(1), item(2)]));
    expect(store.appointments().map((a) => a.id)).toEqual([1, 2]);
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('also loads once more after a load that failed while events arrived', () => {
    TestBed.tick();
    const running = only();
    store.refreshWhenIdle();
    running.flush(null, { status: 500, statusText: 'Server Error' });

    TestBed.tick();
    only().flush(dashboard([item(4)]));
    expect(store.loadError()).toBeNull();
    expect(store.appointments().map((a) => a.id)).toEqual([4]);
  });

  it('reloads at once on a server event when nothing is loading', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    store.refreshWhenIdle();
    TestBed.tick();
    only().flush(dashboard([]));
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('does not reload for an event once the owner has moved to another day', () => {
    TestBed.tick();
    const stale = only();
    store.refreshWhenIdle();

    // The load for the new day starts after the event, so it already reflects it.
    store.step(1);
    TestBed.tick();
    expect(stale.cancelled).toBe(true);
    only().flush(dashboard([]));
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('reloads on a server event or an action of the owner while the calendar is open', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    streamChanges.next();
    TestBed.tick();
    only().flush(dashboard([item(1), item(2)]));

    ownChanges.next();
    TestBed.tick();
    only().flush(dashboard([item(2)]));
    expect(store.appointments().map((a) => a.id)).toEqual([2]);
  });

  it('catches up once on changes made while the calendar section was closed', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    section.destroy();
    streamChanges.next();
    ownChanges.next();
    TestBed.tick();
    expect(requests()).toHaveLength(0);

    open();
    TestBed.tick();
    only().flush(dashboard([item(1), item(2)]));
    expect(store.appointments().map((a) => a.id)).toEqual([1, 2]);
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('opens without a reload when nothing changed while it was closed', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    section.destroy();
    open();
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('holds changes for a hidden tab until it is shown again', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    setVisibility('hidden');
    streamChanges.next();
    TestBed.tick();
    expect(requests()).toHaveLength(0);

    setVisibility('visible');
    TestBed.tick();
    only().flush(dashboard([item(1), item(2)]));
    expect(store.appointments().map((a) => a.id)).toEqual([1, 2]);
  });

  it("shows today in the shop's time zone until the owner moves, and again after Today", () => {
    TestBed.tick();
    only().flush(dashboard([]));
    store.goToToday();
    expect(store.anchor()).toBe('2026-11-24');

    // The shop's zone became known (or midnight passed there): it is already the 25th.
    shopNow.set(new Date(2026, 10, 25, 0, 30));
    expect(store.anchor()).toBe('2026-11-25');

    store.goTo('2026-11-20');
    shopNow.set(new Date(2026, 10, 26, 9));
    expect(store.anchor()).toBe('2026-11-20');

    store.goToToday();
    expect(store.anchor()).toBe('2026-11-26');
    shopNow.set(new Date(2026, 10, 27, 0, 1));
    expect(store.anchor()).toBe('2026-11-27');
    TestBed.tick();
    http.match(() => true).forEach((r) => r.flush(dashboard([])));
  });

  it('empties when the session ends', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));

    TestBed.inject(SessionEvents).notifySessionEnded();
    expect(store.appointments()).toEqual([]);
  });

  it("starts the next admin on today's day view, following today", () => {
    TestBed.tick();
    only().flush(dashboard([]));
    store.setView('week');
    store.goTo('2026-12-15');
    section.destroy();

    TestBed.inject(SessionEvents).notifySessionEnded();
    expect(store.view()).toBe('day');
    expect(store.anchor()).toBe('2026-11-24');
    // ...and it moves on at midnight again.
    shopNow.set(new Date(2026, 10, 25, 0, 1));
    expect(store.anchor()).toBe('2026-11-25');
    TestBed.tick();
    expect(requests()).toHaveLength(0);
  });

  it('loads nothing for the next admin until the calendar is opened again', () => {
    TestBed.tick();
    only().flush(dashboard([item(1)]));
    section.destroy();

    TestBed.inject(SessionEvents).notifySessionEnded();
    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'other-admin');
    TestBed.tick();
    expect(requests()).toHaveLength(0);

    open();
    TestBed.tick();
    only().flush(dashboard([item(5)]));
    expect(store.appointments().map((a) => a.id)).toEqual([5]);
  });
});
