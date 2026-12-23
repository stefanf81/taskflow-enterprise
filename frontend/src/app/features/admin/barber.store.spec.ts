import { TestBed, ComponentFixture } from '@angular/core/testing';
import { Component, DestroyRef, inject } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { BarberStore } from './barber.store';
import { BarbersApi } from '../../core/api/barbers-api';
import { SessionEvents } from '../../core/session-events';
import { AuthState } from '../../core/auth/auth.state';

@Component({ template: '' })
class TestHost {
  readonly store = inject(BarberStore);

  constructor() {
    this.store.showDetails(inject(DestroyRef));
  }
}

describe('BarberStore', () => {
  let store: BarberStore;
  let httpMock: HttpTestingController;
  let fixture: ComponentFixture<TestHost>;

  const mockBarbers = [
    { id: 1, name: 'Alex the Barber', email: 'alex@example.com', phone: '555-0101' },
    { id: 2, name: 'Sara the Stylist', email: 'sara@example.com', phone: '555-0102' },
  ];

  const mockTimeOffs = [
    { id: 1, startDate: '2026-09-01', endDate: '2026-09-05', reason: 'Vacation' },
  ];

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [provideHttpClient(), provideHttpClientTesting(), BarbersApi, BarberStore],
    });

    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'admin');
    fixture = TestBed.createComponent(TestHost);
    store = fixture.componentInstance.store;
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();

    // Flush the initial barbers list auto-request.
    httpMock
      .match((req) => req.url.includes('/api/v1/barbers') && !req.url.includes('time-off'))
      .forEach((req) => req.flush(mockBarbers));
    fixture.detectChanges();

    // The BarberStore constructor has an effect() that auto-selects barber
    // id=1 when barbers load. In zoneless mode the effect may not fire
    // synchronously in tests, so trigger it manually.
    store.selectedBarberId.set(1);
    fixture.detectChanges();

    // Now the timeOffsResource request function returns a URL; flush it.
    httpMock
      .match((req) => req.url.includes('/api/v1/barbers/1/time-off'))
      .forEach((req) => req.flush(mockTimeOffs));
    flushSchedules();
    fixture.detectChanges();
  });

  /** The selected barber's weekly hours load alongside the time off. */
  const flushSchedules = () =>
    httpMock
      .match((req) => /\/api\/v1\/barbers\/\d+\/schedule$/.test(req.url))
      .forEach((req) => req.flush({ days: mockSchedule, revision: 'rev-1' }));

  const mockSchedule = [{ dayOfWeek: 1, opens: '09:00', closes: '17:00' }];

  afterEach(() => {
    flushSchedules();
    httpMock.verify();
  });

  describe('weekly hours', () => {
    const change = {
      days: [{ dayOfWeek: 1, opens: '09:00', closes: '15:00' }],
      expectedRevision: 'rev-1',
      cancelConflictingAppointments: false,
    };

    it('loads the selected barber’s weekly hours with their revision', () => {
      expect(store.schedule()).toEqual({ days: mockSchedule, revision: 'rev-1' });
    });

    it('previews a change and reports nothing on success', async () => {
      const pending = store.previewSchedule(1, change);
      const req = httpMock.expectOne('/api/v1/barbers/1/schedule/preview');
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(change);
      req.flush({ conflictCount: 2, conflictsRevision: 'c-1' });

      await expect(pending).resolves.toEqual({ conflictCount: 2, conflictsRevision: 'c-1' });
      expect(store.isSaving()).toBe(false);
    });

    it('applies a saved schedule and tells the public readers the hours changed', async () => {
      const saved = { days: change.days, revision: 'rev-2' };
      const pending = store.updateSchedule(1, {
        ...change,
        expectedConflicts: 'c-1',
        cancelConflictingAppointments: true,
      });
      httpMock.expectOne('/api/v1/barbers/1/schedule').flush(saved);

      await expect(pending).resolves.toEqual(saved);
      expect(store.schedule()).toEqual(saved);
      expect(store.actionSuccessMessage()).toBe('Weekly schedule updated.');
    });

    it('reloads the hours when the server says they changed meanwhile (409)', async () => {
      const pending = store.updateSchedule(1, change);
      httpMock
        .expectOne('/api/v1/barbers/1/schedule')
        .flush(
          { message: 'The schedule changed. Reload it before saving.' },
          { status: 409, statusText: 'Conflict' },
        );

      await expect(pending).resolves.toBeNull();
      expect(store.actionErrorMessage()).toBe('The schedule changed. Reload it before saving.');
      fixture.detectChanges();
      const reload = httpMock.expectOne(
        (req) => req.url === '/api/v1/barbers/1/schedule' && req.method === 'GET',
      );
      reload.flush({ days: [], revision: 'rev-3' });
    });
  });

  it('should initialize with barbers, auto-select first, and load time-offs', () => {
    expect(store.barbers()).toEqual(mockBarbers);
    expect(store.selectedBarberId()).toBe(1);
    expect(store.timeOffs()).toEqual(mockTimeOffs);
    expect(store.actionErrorMessage()).toBeNull();
    expect(store.actionSuccessMessage()).toBeNull();
    expect(store.isSaving()).toBe(false);
  });

  it('should select a specific barber', () => {
    store.selectBarber(2);
    expect(store.selectedBarberId()).toBe(2);
  });

  it('should load time-offs for a selected barber', async () => {
    store.loadTimeOffs(2);
    fixture.detectChanges();

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/barbers/2/time-off'));
    expect(req.request.method).toBe('GET');
    req.flush(mockTimeOffs);
    flushSchedules();

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.timeOffs()).toEqual(mockTimeOffs);
    expect(store.selectedBarberId()).toBe(2);
  });

  it('should add time-off via the API and reload the time-offs list', async () => {
    const newTimeOff = { startDate: '2026-10-01', endDate: '2026-10-03', reason: 'Personal' };

    const saving = store.addTimeOff(newTimeOff);

    const postReq = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/barbers/1/time-off') && r.method === 'POST',
    );
    expect(postReq.request.body).toEqual(newTimeOff);
    postReq.flush({ id: 2, ...newTimeOff });
    expect(await saving).toBe(true);

    // After successful POST, the store reloads time-offs via httpResource.reload()
    fixture.detectChanges();
    const getReq = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/barbers/1/time-off') && r.method === 'GET',
    );
    getReq.flush([...mockTimeOffs, { id: 2, ...newTimeOff }]);

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.actionSuccessMessage()).toBe('Time off added successfully.');
    expect(store.isSaving()).toBe(false);
  });

  it('should surface a time-off write error on actionErrorMessage', async () => {
    const saving = store.addTimeOff({
      startDate: '2026-10-01',
      endDate: '2026-10-01',
      reason: 'Test',
    });

    const req = httpMock.expectOne(
      (r) => r.url.includes('/api/v1/barbers/1/time-off') && r.method === 'POST',
    );
    req.error(new ProgressEvent('error'), { status: 400, statusText: 'Bad Request' });

    expect(await saving).toBe(false);
    expect(store.actionErrorMessage()).toBeTruthy();
    expect(store.actionErrorMessage()).not.toBeNull();
    expect(store.isSaving()).toBe(false);
  });

  it('should reload barbers via loadBarbers', async () => {
    store.loadBarbers();
    fixture.detectChanges();

    // loadBarbers reloads barbersResource. Flush both barbers and time-offs.
    httpMock
      .match((req) => req.url.includes('/api/v1/barbers') && !req.url.includes('time-off'))
      .forEach((r) => r.flush([mockBarbers[0]]));
    httpMock
      .match((req) => req.url.includes('/api/v1/barbers/1/time-off'))
      .forEach((r) => r.flush(mockTimeOffs));

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.barbers().length).toBe(1);
  });

  it('should not add time-off if no barber is selected', async () => {
    // Clear the selected barber.
    store.selectedBarberId.set(null);
    expect(
      await store.addTimeOff({ startDate: '2026-10-01', endDate: '2026-10-03', reason: 'Test' }),
    ).toBe(false);

    // The method returns early when no barber is selected, so no HTTP request.
    httpMock.expectNone((req) => req.url.includes('/api/v1/barbers'));
  });

  it('keeps barbers and time-offs readable after failed loads (FE-1)', async () => {
    store.loadBarbers();
    fixture.detectChanges();
    httpMock
      .match((req) => req.url.includes('/api/v1/barbers') && !req.url.includes('time-off'))
      .forEach((r) => r.error(new ProgressEvent('error'), { status: 500, statusText: 'x' }));
    store.loadTimeOffs(1);
    fixture.detectChanges();
    httpMock
      .match((req) => req.url.includes('/api/v1/barbers/1/time-off'))
      .forEach((r) => r.error(new ProgressEvent('error'), { status: 500, statusText: 'x' }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.errorMessage()).toBe('Could not load barbers.');
    expect(() => store.barbers()).not.toThrow();
    expect(store.barbers()).toEqual([]);
    expect(() => store.timeOffs()).not.toThrow();
    expect(store.timeOffs()).toEqual([]);
  });

  it('resolves addTimeOff with true/false so callers reset forms only on success (FE-13)', async () => {
    const ok = store.addTimeOff({ startDate: '2026-10-01', endDate: '2026-10-02', reason: '' });
    httpMock
      .expectOne((r) => r.url.includes('/api/v1/barbers/1/time-off') && r.method === 'POST')
      .flush({ id: 5, startDate: '2026-10-01', endDate: '2026-10-02', reason: '' });
    expect(await ok).toBe(true);
    fixture.detectChanges();
    httpMock.match((r) => r.url.includes('/api/v1/barbers/1/time-off')).forEach((r) => r.flush([]));

    const failed = store.addTimeOff({ startDate: '2026-10-01', endDate: '2026-10-02', reason: '' });
    httpMock
      .expectOne((r) => r.url.includes('/api/v1/barbers/1/time-off') && r.method === 'POST')
      .flush({ message: 'Overlap' }, { status: 409, statusText: 'Conflict' });
    expect(await failed).toBe(false);
    expect(store.actionErrorMessage()).toBe('Overlap');
  });

  it('drops answers that arrive after the session ended', async () => {
    const change = { days: [], expectedRevision: 'rev-1', cancelConflictingAppointments: false };
    const calls: [() => Promise<unknown>, string][] = [
      [
        () => store.createBarber({ name: 'Kim', email: 'k@example.com', phone: '1' }),
        '/api/v1/barbers',
      ],
      [() => store.previewSchedule(1, change), '/api/v1/barbers/1/schedule/preview'],
      [() => store.updateSchedule(1, change), '/api/v1/barbers/1/schedule'],
    ];
    for (const [call, url] of calls) {
      const pending = call();
      const request = httpMock.expectOne((r) => r.url === url && r.method !== 'GET');
      TestBed.inject(SessionEvents).notifySessionEnded();
      expect(request.cancelled).toBe(true);
      await expect(pending).resolves.toBeNull();
      expect(store.isSaving()).toBe(false);
      expect(store.actionSuccessMessage()).toBeNull();
    }
    httpMock.match(() => true);
  });

  it('does not keep the result of an action for the next visit', () => {
    store.actionErrorMessage.set('Old error');
    store.actionSuccessMessage.set('Old success');
    fixture.destroy();
    expect(store.actionErrorMessage()).toBeNull();
    expect(store.actionSuccessMessage()).toBeNull();
  });

  it('clears action banners only when changing barber, including via loadTimeOffs', () => {
    store.actionErrorMessage.set('Old error');
    store.actionSuccessMessage.set('Old success');
    store.selectBarber(1);
    expect(store.actionSuccessMessage()).toBe('Old success');

    store.selectBarber(2);
    expect(store.actionErrorMessage()).toBeNull();
    expect(store.actionSuccessMessage()).toBeNull();

    store.actionSuccessMessage.set('Another success');
    store.loadTimeOffs(1);
    expect(store.actionSuccessMessage()).toBeNull();
  });

  it('does not show a time-off error for the previous barber after switching mid-request', async () => {
    const saving = store.addTimeOff({ startDate: '2026-10-01', endDate: '2026-10-02' });
    const request = httpMock.expectOne('/api/v1/barbers/1/time-off');
    store.selectBarber(2);
    request.flush({ message: 'Bookings changed' }, { status: 409, statusText: 'Conflict' });
    expect(await saving).toBe(false);
    expect(store.actionErrorMessage()).toBeNull();
  });

  it('ignores a second add while one is saving', () => {
    void store.addTimeOff({ startDate: '2026-10-01', endDate: '2026-10-02', reason: '' });
    void store.addTimeOff({ startDate: '2026-10-03', endDate: '2026-10-04', reason: '' });
    const posts = httpMock.match((r) => r.method === 'POST');
    expect(posts).toHaveLength(1);
    posts[0]!.flush({ id: 5, startDate: '2026-10-01', endDate: '2026-10-02', reason: '' });
    httpMock.match((r) => r.url.includes('/api/v1/barbers/1/time-off')).forEach((r) => r.flush([]));
  });

  it('clears admin roster data, selection and banners when the session ends and reloads on re-login', async () => {
    store.actionErrorMessage.set('boom');
    store.actionSuccessMessage.set('ok');
    expect(store.barbers()).toHaveLength(2);
    expect(store.selectedBarberId()).toBe(1);

    const auth = TestBed.inject(AuthState);
    auth.clear();
    fixture.detectChanges();

    expect(store.barbers()).toEqual([]);
    expect(store.timeOffs()).toEqual([]);
    expect(store.schedule()).toBeNull();
    expect(store.selectedBarberId()).toBeNull();
    expect(store.actionErrorMessage()).toBeNull();
    expect(store.actionSuccessMessage()).toBeNull();

    // Non-admin sign-in never triggers admin roster requests.
    auth.applyRole('ROLE_CUSTOMER', 'jane@example.com');
    fixture.detectChanges();
    httpMock.expectNone((r) => r.url.includes('/api/v1/barbers'));

    // Admin re-login reloads the roster automatically.
    auth.applyRole('ROLE_ADMIN', 'admin');
    fixture.detectChanges();
    httpMock.expectOne('/api/v1/barbers/admin').flush(mockBarbers);
    await Promise.resolve();
    fixture.detectChanges();
    httpMock.match((r) => r.url.includes('/time-off')).forEach((r) => r.flush(mockTimeOffs));
    flushSchedules();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.barbers()).toEqual(mockBarbers);
  });
});
