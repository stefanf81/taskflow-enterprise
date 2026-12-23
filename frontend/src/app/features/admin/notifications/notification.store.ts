import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { asyncScheduler, throttleTime } from 'rxjs';
import { AuthState } from '../../../core/auth/auth.state';
import { NotificationItem } from '../../../types/api';
import { NotificationsApi } from '../../../core/api/notifications-api';
import { refreshResource, safeResourceValue } from '../../../core/resource-utils';
import { SessionEvents } from '../../../core/session-events';
import { notificationOutboxResponseListSchema } from '@taskflow/schemas';
import { AdminEventsService } from '../admin-events.service';

/**
 * The owner's notification outbox. It lives for the whole app, but the section that shows it is
 * mounted only while open: the section calls {@link show}. Nothing loads before its first visit in
 * a session; every later visit reloads, and so does each booking change while it is open (an
 * approval queues a message).
 */
@Injectable({ providedIn: 'root' })
export class NotificationStore {
  private readonly notificationsApi = inject(NotificationsApi);
  private readonly authState = inject(AuthState);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly destroyRef = inject(DestroyRef);
  private readonly refreshTick = signal(0);
  /** The section has been opened in this session: until then nothing is loaded. */
  private readonly wanted = signal(false);
  /** The section is mounted. */
  private shown = false;
  /** A booking changed while a load was running: load once more when it settles. */
  private refreshPending = false;

  private readonly notificationsResource = httpResource<NotificationItem[]>(
    () => {
      if (!this.authState.isLoggedIn() || this.authState.role() !== 'ROLE_ADMIN') {
        return undefined;
      }
      if (!this.wanted()) return undefined;
      this.refreshTick();
      return { url: this.notificationsApi.listUrl };
    },
    {
      defaultValue: [],
      parse: (raw) => notificationOutboxResponseListSchema.parse(raw),
    },
  );

  /** Error-safe: an empty list (never a throw) while loading or after a failed load. */
  readonly notifications = safeResourceValue<NotificationItem[]>(this.notificationsResource, []);
  readonly isLoading = this.notificationsResource.isLoading;
  readonly errorMessage = computed(() => {
    const err = this.notificationsResource.error();
    return err ? 'Could not load notification outbox.' : null;
  });

  constructor() {
    // Every session starts after one ended (or with the page): the next admin loads the outbox
    // when they open it, once, rather than at sign-in and again then.
    this.sessionEvents.sessionEnded.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.wanted.set(false);
      this.refreshPending = false;
      this.notificationsResource.set([]);
    });

    inject(AdminEventsService)
      .appointmentChanges.pipe(
        throttleTime(300, asyncScheduler, { leading: true, trailing: true }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        if (this.shown) this.refreshWhenIdle();
      });

    // The follow-up load of refreshWhenIdle() (dropped when the admin signed out: idle).
    effect(() => {
      const status = this.notificationsResource.status();
      if (!this.refreshPending || status === 'loading' || status === 'reloading') return;
      this.refreshPending = false;
      if (status !== 'idle') untracked(() => this.loadNotifications());
    });
  }

  /**
   * Called by the outbox section while it is mounted. The first visit of a session starts the
   * load; messages are queued and sent while the section is closed, so every later one reloads.
   */
  show(owner: DestroyRef): void {
    if (untracked(this.wanted)) this.loadNotifications();
    else this.wanted.set(true);
    this.shown = true;
    owner.onDestroy(() => (this.shown = false));
  }

  /** Restarting the running load on every event would blank the list (see `AppointmentStore`). */
  private refreshWhenIdle(): void {
    if (this.notificationsResource.isLoading()) this.refreshPending = true;
    else this.loadNotifications();
  }

  loadNotifications(): void {
    refreshResource(this.notificationsResource, this.refreshTick);
  }
}
