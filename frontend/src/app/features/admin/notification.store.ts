import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { asyncScheduler, merge, throttleTime } from 'rxjs';
import { AuthState } from '../../core/auth/auth.state';
import { NotificationItem } from '../../types/api';
import { NotificationsApi } from '../../core/api/notifications-api';
import { refreshResource, safeResourceValue } from '../../core/resource-utils';
import { SessionEvents } from '../../core/session-events';
import { notificationOutboxResponseListSchema } from '@taskflow/schemas';
import { AdminEventsService } from './admin-events.service';

/**
 * The owner's notification outbox. It lives for the whole app, but the section that shows it is
 * mounted only while open: the section calls {@link show}, and the list is reloaded on every visit
 * after the first and on each booking change while it is open (an approval queues a message).
 */
@Injectable({ providedIn: 'root' })
export class NotificationStore {
  private readonly notificationsApi = inject(NotificationsApi);
  private readonly authState = inject(AuthState);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly destroyRef = inject(DestroyRef);
  private readonly refreshTick = signal(0);
  /** The section has been opened since the store was created (or the session changed). */
  private visited = false;
  /** The section is mounted. */
  private shown = false;

  private readonly notificationsResource = httpResource<NotificationItem[]>(
    () => {
      if (!this.authState.isLoggedIn() || this.authState.role() !== 'ROLE_ADMIN') {
        return undefined;
      }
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
    merge(this.sessionEvents.sessionEnded, this.sessionEvents.sessionStarted)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.notificationsResource.set([]);
        this.refreshTick.update((n) => n + 1);
      });

    inject(AdminEventsService)
      .appointmentChanges.pipe(
        throttleTime(300, asyncScheduler, { leading: true, trailing: true }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        if (this.shown) this.loadNotifications();
      });
  }

  /**
   * Called by the outbox section while it is mounted. Messages are queued and sent while it is
   * closed, so every visit after the first reloads the list (the first load is already running).
   */
  show(owner: DestroyRef): void {
    if (this.visited) this.loadNotifications();
    this.visited = true;
    this.shown = true;
    owner.onDestroy(() => (this.shown = false));
  }

  loadNotifications(): void {
    refreshResource(this.notificationsResource, this.refreshTick);
  }
}
