import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdminEventsService } from '../admin-events.service';
import { AdminNotificationsTab } from './admin-notifications-tab';
import { AuthState } from '../../../core/auth/auth.state';

describe('AdminNotificationsTab', () => {
  let fixture: ComponentFixture<AdminNotificationsTab>;
  let httpMock: HttpTestingController;
  let bookingChanges: Subject<void>;

  const element = () => fixture.nativeElement as HTMLElement;
  const text = () => element().textContent ?? '';

  async function respond(body: object, status = 200): Promise<void> {
    const req = httpMock.expectOne('/api/v1/notifications');
    if (status === 200) {
      req.flush(body);
    } else {
      req.flush(body, { status, statusText: 'Error' });
    }
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    bookingChanges = new Subject<void>();
    await TestBed.configureTestingModule({
      imports: [AdminNotificationsTab],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AdminEventsService, useFactory: () => ({ appointmentChanges: bookingChanges }) },
      ],
    }).compileComponents();

    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'admin');
    fixture = TestBed.createComponent(AdminNotificationsTab);
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  afterEach(() => httpMock.verify());

  it('shows a loading state instead of the empty message while the outbox request is pending', async () => {
    expect(text()).toContain('Loading notification outbox');
    expect(text()).not.toContain('No notifications sent yet');
    await respond([]);
  });

  it('lists outbox entries, including ones not sent yet', async () => {
    await respond([
      {
        id: 1,
        message: 'Your appointment is confirmed',
        recipient: 'a***@example.com',
        retryCount: 0,
        sentAt: '2026-07-01T09:00:00',
        status: 'SENT',
        type: 'EMAIL',
      },
      {
        id: 2,
        message: 'Reminder',
        recipient: 'b***@example.com',
        retryCount: 1,
        status: 'PENDING',
      },
    ]);

    expect(text()).toContain('EMAIL');
    expect(text()).toContain('a***@example.com');
    expect(text()).toContain('Your appointment is confirmed');
    expect(text()).toContain('Reminder');
    // Each status gets its own badge colour (a failed or pending message is no longer green).
    const badges = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('app-status-badge'),
    );
    expect(badges.map((b) => b.textContent?.trim())).toEqual(['Sent', 'Pending']);
    expect(badges[0]!.classList).toContain('tone-success');
    expect(badges[1]!.classList).toContain('tone-warning');
    expect(text()).not.toContain('No notifications sent yet');
  });

  it('shows an empty state when nothing was sent', async () => {
    await respond([]);
    expect(text()).toContain('No notifications sent yet');
  });

  it('shows the error with a Retry button that reloads the outbox', async () => {
    await respond({ message: 'boom' }, 500);
    expect(text()).toContain('Could not load notification outbox.');
    expect(text()).not.toContain('No notifications sent yet');

    const retry = Array.from(element().querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry'),
    );
    expect(retry).toBeDefined();
    retry!.click();
    fixture.detectChanges();

    await respond([]);
    expect(text()).not.toContain('Could not load notification outbox.');
    expect(text()).toContain('No notifications sent yet');
  });

  const refreshButton = () =>
    Array.from(element().querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Refresh',
    ) as HTMLButtonElement;

  it('reloads the outbox on every visit after the first', async () => {
    await respond([]);
    fixture.destroy();

    fixture = TestBed.createComponent(AdminNotificationsTab);
    fixture.detectChanges();
    await respond([
      {
        id: 3,
        message: 'Your appointment is confirmed',
        recipient: 'c***@example.com',
        retryCount: 0,
        sentAt: '2026-07-01T09:00:00',
        status: 'PENDING',
        type: 'EMAIL',
      },
    ]);
    expect(text()).toContain('Your appointment is confirmed');
  });

  it('reloads on a booking change while open, and not once it is closed', async () => {
    await respond([]);

    bookingChanges.next();
    fixture.detectChanges();
    await respond([]);

    fixture.destroy();
    // Past the 300 ms throttle window, so this one would be passed on at once.
    await new Promise((resolve) => setTimeout(resolve, 350));
    bookingChanges.next();
    TestBed.tick();
    httpMock.expectNone('/api/v1/notifications');
  });

  it('reloads on Refresh (delivery happens later and sends no event)', async () => {
    await respond([]);
    refreshButton().click();
    fixture.detectChanges();
    expect(refreshButton().disabled).toBe(true);
    await respond([]);
    expect(refreshButton().disabled).toBe(false);
  });
});
