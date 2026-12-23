import { TestBed, ComponentFixture } from '@angular/core/testing';
import { Component, DestroyRef, inject } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { NotificationStore } from './notification.store';
import { NotificationItem } from '../../../types/api';
import { Subject } from 'rxjs';
import { AdminEventsService } from '../admin-events.service';
import { AuthState } from '../../../core/auth/auth.state';

@Component({ template: '' })
class TestHost {
  readonly store = inject(NotificationStore);
  constructor() {
    // The outbox section shows it while mounted.
    this.store.show(inject(DestroyRef));
  }
}

describe('NotificationStore', () => {
  let store: NotificationStore;
  let httpMock: HttpTestingController;
  let changes: Subject<void>;
  let fixture: ComponentFixture<TestHost>;

  const mockNotifications: NotificationItem[] = [
    {
      id: 1,
      recipient: 'alice@example.com',
      type: 'EMAIL',
      message: 'Your appointment is confirmed',
      sentAt: '2026-07-01T10:00:00',
      status: 'SENT',
      retryCount: 0,
    },
    {
      id: 2,
      recipient: 'bob@example.com',
      type: 'EMAIL',
      message: 'Reminder: Appointment tomorrow',
      sentAt: '2026-07-02T08:00:00',
      status: 'SENT',
      retryCount: 0,
    },
  ];

  beforeEach(async () => {
    changes = new Subject();
    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        NotificationStore,
        { provide: AdminEventsService, useValue: { appointmentChanges: changes } },
      ],
    });

    fixture = TestBed.createComponent(TestHost);
    store = fixture.componentInstance.store;
    httpMock = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'admin');
    fixture.detectChanges();

    // Flush the initial auto-triggered httpResource request.
    httpMock
      .match((req) => req.url.includes('/api/v1/notifications'))
      .forEach((req) => req.flush([]));
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('does not request notifications for guests or customers and clears cached data on logout', async () => {
    store.loadNotifications();
    fixture.detectChanges();
    httpMock.expectOne((r) => r.url.includes('/api/v1/notifications')).flush(mockNotifications);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.notifications().length).toBe(2);

    const authState = TestBed.inject(AuthState);
    authState.clear();
    fixture.detectChanges();
    expect(store.notifications()).toEqual([]);

    authState.applyRole('ROLE_CUSTOMER', 'customer');
    fixture.detectChanges();
    httpMock.expectNone((r) => r.url.includes('/api/v1/notifications'));
  });

  it('loads once on the first visit after signing in again, and nothing before it', async () => {
    const authState = TestBed.inject(AuthState);
    authState.clear();
    fixture.destroy();
    authState.applyRole('ROLE_ADMIN', 'admin');
    TestBed.tick();
    httpMock.expectNone((r) => r.url.includes('/api/v1/notifications'));

    fixture = TestBed.createComponent(TestHost);
    fixture.detectChanges();
    httpMock.expectOne((r) => r.url.includes('/api/v1/notifications')).flush(mockNotifications);
    await fixture.whenStable();
    expect(store.notifications().length).toBe(2);
  });

  it('should initialize with empty notifications', () => {
    expect(store.notifications()).toEqual([]);
    expect(store.errorMessage()).toBeNull();
  });

  it('should load notifications via loadNotifications', async () => {
    store.loadNotifications();
    fixture.detectChanges();

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/notifications'));
    expect(req.request.method).toBe('GET');
    req.flush(mockNotifications);

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.notifications().length).toBe(2);
    expect(store.notifications()[0]!.recipient).toBe('alice@example.com');
  });

  it('lets a running load finish when a booking changes, then loads once more', async () => {
    const isOutbox = (r: { url: string }) => r.url.includes('/api/v1/notifications');
    store.loadNotifications();
    TestBed.tick();
    const running = httpMock.expectOne(isOutbox);

    changes.next();
    TestBed.tick();
    expect(running.cancelled).toBe(false);
    httpMock.expectNone(isOutbox);

    running.flush(mockNotifications);
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.tick();
    expect(store.notifications().length).toBe(2);
    httpMock.expectOne(isOutbox).flush([mockNotifications[0]]);
    await fixture.whenStable();
    expect(store.notifications().length).toBe(1);
  });

  it('should surface error message on HTTP failure', async () => {
    store.loadNotifications();
    fixture.detectChanges();

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/notifications'));
    req.error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.errorMessage()).toBe('Could not load notification outbox.');
    expect(() => store.notifications()).not.toThrow();
    expect(store.notifications()).toEqual([]);
  });

  it('should reload notifications on repeated calls', async () => {
    // First load
    store.loadNotifications();
    fixture.detectChanges();
    httpMock.expectOne((r) => r.url.includes('/api/v1/notifications')).flush(mockNotifications);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.notifications().length).toBe(2);

    // Second load
    store.loadNotifications();
    fixture.detectChanges();
    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/notifications'));
    req.flush([mockNotifications[0]]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.notifications().length).toBe(1);
  });
});
