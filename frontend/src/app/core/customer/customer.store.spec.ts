import { TestBed, ComponentFixture } from '@angular/core/testing';
import { Component, inject } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { CustomerStore } from './customer.store';
import { AppointmentPage } from '../../types/api';
import { AppointmentsApi } from '../api/appointments-api';
import { AuthState } from '../auth/auth.state';
import { FlashMessages } from '../ui/flash-messages';

@Component({ template: '' })
class TestHost {
  readonly store = inject(CustomerStore);
}

describe('CustomerStore', () => {
  let store: CustomerStore;
  let httpMock: HttpTestingController;
  let fixture: ComponentFixture<TestHost>;

  const mockAppointments: AppointmentPage = {
    content: [
      {
        id: 1,
        publicId: 'pub-1',
        customerName: 'Alice',
        customerEmail: 'alice@example.com',
        customerPhone: '123',
        barberName: 'Alex',
        bookingDate: '2026-08-01',
        bookingTime: '09:00',
        serviceType: 'Classic Haircut',
        status: 'PENDING',
        createdAt: '2026-07-01T00:00:00',
        updatedAt: '2026-07-01T00:00:00',
      },
    ],
    page: { number: 0, size: 10, totalElements: 11, totalPages: 2 },
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [provideHttpClient(), provideHttpClientTesting(), AppointmentsApi, CustomerStore],
    });

    fixture = TestBed.createComponent(TestHost);
    store = fixture.componentInstance.store;
    httpMock = TestBed.inject(HttpTestingController);

    // B2: the resource is gated on auth — log in so the initial fetch fires.
    TestBed.inject(AuthState).applyRole('ROLE_CUSTOMER', 'customer');

    fixture.detectChanges();

    // Flush the initial auto-triggered httpResource request
    httpMock
      .match((req) => req.url.includes('/api/v1/customer/appointments'))
      .forEach((req) => req.flush(mockAppointments));
    fixture.detectChanges();
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('does not request the customer listing for a signed-in admin', () => {
    const authState = TestBed.inject(AuthState);
    authState.clear();
    fixture.detectChanges();
    authState.applyRole('ROLE_ADMIN', 'admin');
    fixture.detectChanges();

    httpMock.expectNone((req) => req.url.includes('/api/v1/customer/appointments'));
  });

  it('should initialize with default values', () => {
    expect(store.currentPage()).toBe(0);
    expect(store.appointments()).toEqual(mockAppointments.content);
    expect(store.cancelErrorMessage()).toBeNull();
    expect(store.isCancelling()).toBe(false);
  });

  it('should reload appointments via loadAppointments', () => {
    store.loadAppointments();
    fixture.detectChanges();

    const req = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.method === 'GET',
    );
    expect(req.request.url).toContain('page=0');
    expect(req.request.url).toContain('size=10');
    req.flush(mockAppointments);
    fixture.detectChanges();

    expect(store.appointments().length).toBe(1);
    expect(store.appointments()[0]!.customerName).toBe('Alice');
  });

  it('keeps the current page on screen while the next one loads', async () => {
    await fixture.whenStable();
    expect(store.appointments()).toEqual(mockAppointments.content);

    store.nextPage();
    fixture.detectChanges();
    const next = httpMock.expectOne((r) => r.url.includes('page=1'));

    expect(store.isLoading()).toBe(true);
    expect(store.appointments()).toEqual(mockAppointments.content);
    expect(store.totalPages()).toBe(2);

    const content = [{ ...mockAppointments.content[0]!, id: 11 }];
    next.flush({
      content,
      page: { ...mockAppointments.page, number: 1 },
    } satisfies AppointmentPage);
    await fixture.whenStable();
    expect(store.appointments()).toEqual(content);
  });

  it('should load a second page with nested metadata', async () => {
    store.currentPage.set(1);
    fixture.detectChanges();
    await Promise.resolve();

    const req = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.method === 'GET',
    );
    expect(req.request.url).toContain('page=1');
    const content = [{ ...mockAppointments.content[0]!, id: 11, customerName: 'Bob' }];
    req.flush({
      content,
      page: { ...mockAppointments.page, number: 1 },
    } satisfies AppointmentPage);
    await Promise.resolve();
    fixture.detectChanges();

    expect(store.currentPage()).toBe(1);
    expect(store.appointments()).toEqual(content);
  });

  it('should cancel an appointment via cancelAppointment', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    store.cancelAppointment('test-public-uuid');

    const req = httpMock.expectOne((r) =>
      r.url.includes('/api/v1/customer/appointments/test-public-uuid'),
    );
    expect(req.request.method).toBe('DELETE');
    req.flush(null);

    expect(store.isCancelling()).toBe(false);
    expect(store.cancelErrorMessage()).toBeNull();
    expect(TestBed.inject(FlashMessages).successMessage()).toContain('Booking cancelled.');
  });

  it('drops answers that arrive after the session ended', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    store.cancelAppointment('a');
    store.exportCalendar('b');
    const moved = store.rescheduleAppointment('c', '2026-08-03', '10:00');
    const requests = httpMock.match((r) => /appointments\/[abc]/.test(r.url));
    expect(requests).toHaveLength(3);

    TestBed.inject(AuthState).clear();

    expect(requests.every((r) => r.cancelled)).toBe(true);
    await expect(moved).resolves.toBe(false);
    expect(TestBed.inject(FlashMessages).successMessage()).toBeNull();
  });

  it('should skip cancellation if the user does not confirm', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    store.cancelAppointment('uuid-1');

    httpMock.expectNone((r) => r.url.includes('/api/v1/customer/appointments'));
    expect(store.isCancelling()).toBe(false);
  });

  it('should surface a cancel error on API failure', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    store.cancelAppointment('uuid-2');

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/customer/appointments/uuid-2'));
    req.error(new ProgressEvent('error'), { status: 400, statusText: 'Bad Request' });

    expect(store.isCancelling()).toBe(false);
    expect(store.cancelErrorMessage()).toBeTruthy();
    expect(store.cancelErrorMessage()).not.toBeNull();
  });

  it('should extract error detail from backend response (error case)', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    store.cancelAppointment('uuid-3');

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/customer/appointments/uuid-3'));
    req.flush(
      { message: 'Cannot cancel within 24 hours' },
      { status: 400, statusText: 'Bad Request' },
    );

    expect(store.cancelErrorMessage()).toBeTruthy();
  });

  it('should NOT fetch appointments when logged out (B2 auth gate)', () => {
    TestBed.inject(AuthState).isLoggedIn.set(false);
    fixture.detectChanges();

    store.loadAppointments();
    fixture.detectChanges();

    httpMock.expectNone((r) => r.url.includes('/api/v1/customer/appointments'));
  });

  it('should expose pagination metadata and page through results', async () => {
    expect(store.totalPages()).toBe(2);
    expect(store.totalElements()).toBe(11);

    store.nextPage();
    fixture.detectChanges();
    await Promise.resolve();

    const req = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.url.includes('page=1'),
    );
    req.flush({ content: [], page: { ...mockAppointments.page, number: 1, totalPages: 2 } });
    await Promise.resolve();
    fixture.detectChanges();

    expect(store.currentPage()).toBe(1);
  });

  it('should not page before the first or past the last page', () => {
    store.prevPage();
    expect(store.currentPage()).toBe(0);

    store.setPage(5);
    expect(store.currentPage()).toBe(0);
  });

  it('should surface a distinct load error instead of an empty list', async () => {
    store.loadAppointments();
    fixture.detectChanges();

    const req = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.method === 'GET',
    );
    req.error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });
    await Promise.resolve();
    fixture.detectChanges();

    expect(store.loadErrorMessage()).toBe('Could not load your appointments. Please retry.');
    expect(store.isLoading()).toBe(false);
  });

  it('should step back a page when cancelling the last row on a non-zero page', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    store.currentPage.set(1);
    fixture.detectChanges();
    await Promise.resolve();
    const pageOne = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.url.includes('page=1'),
    );
    pageOne.flush({
      content: [{ ...mockAppointments.content[0]!, id: 11 }],
      page: { ...mockAppointments.page, number: 1 },
    });
    await Promise.resolve();
    fixture.detectChanges();

    store.cancelAppointment('pub-1');
    const del = httpMock.expectOne((r) => r.url.includes('/api/v1/customer/appointments/pub-1'));
    del.flush(null);
    await Promise.resolve();
    fixture.detectChanges();

    // The refresh finds page 1 gone (only one page left): the store steps back by itself.
    const refreshed = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.url.includes('page=1'),
    );
    refreshed.flush({
      content: [],
      page: { number: 1, size: 10, totalElements: 10, totalPages: 1 },
    });
    await Promise.resolve();
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(store.currentPage()).toBe(0);
    const reload = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/customer/appointments') && r.url.includes('page=0'),
    );
    reload.flush(mockAppointments);
    await Promise.resolve();
  });

  it('keeps every list signal readable after a failed load (FE-1)', async () => {
    store.loadAppointments();
    fixture.detectChanges();
    httpMock
      .expectOne((r) => r.url.includes('/api/v1/customer/appointments'))
      .error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.loadErrorMessage()).not.toBeNull();
    expect(() => store.appointments()).not.toThrow();
    expect(store.appointments()).toEqual([]);
    expect(store.totalPages()).toBe(1);
    expect(store.totalElements()).toBe(0);
  });

  it('restarts a load already in flight instead of dropping the refresh (FE-6)', () => {
    store.loadAppointments(); // settles into a load
    fixture.detectChanges();
    const first = httpMock.expectOne((r) => r.url.includes('/api/v1/customer/appointments'));

    store.loadAppointments(); // reload() is a no-op now; the counter restarts the load
    fixture.detectChanges();

    const open = httpMock.match((r) => r.url.includes('/api/v1/customer/appointments'));
    expect(first.cancelled).toBe(true);
    const live = open.filter((r) => !r.cancelled);
    expect(live).toHaveLength(1);
    live[0]!.flush(mockAppointments);
  });

  it('resets page and messages when the session ends (FE-8)', () => {
    store.currentPage.set(1);
    store.cancelErrorMessage.set('nope');
    store.isCancelling.set(true);

    TestBed.inject(AuthState).clear();

    expect(store.currentPage()).toBe(0);
    expect(store.cancelErrorMessage()).toBeNull();
    expect(store.isCancelling()).toBe(false);
    httpMock.match(() => true);
  });

  it("never shows the previous customer's bookings while the next customer's load", () => {
    expect(store.appointments()).toHaveLength(1);

    // Nothing reads the list while signed out (the portal shows no bookings then).
    TestBed.inject(AuthState).clear();
    fixture.detectChanges();
    TestBed.inject(AuthState).applyRole('ROLE_CUSTOMER', 'bob@example.com');
    fixture.detectChanges();

    const pending = httpMock.expectOne((r) => r.url.includes('/api/v1/customer/appointments'));
    expect(store.appointments()).toEqual([]);
    pending.flush(mockAppointments);
  });

  it('does not show a stale cancel error for a 401 (the expiry flow explains it)', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    store.cancelAppointment('pub-1');
    httpMock
      .expectOne((r) => r.url.includes('/api/v1/customer/appointments/pub-1'))
      .flush(null, { status: 401, statusText: 'Unauthorized' });

    expect(store.cancelErrorMessage()).toBeNull();
    httpMock.match(() => true);
  });
});
