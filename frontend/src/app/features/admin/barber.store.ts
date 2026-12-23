import { Injectable, signal, computed, inject, effect, DestroyRef } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, map, merge, Observable, takeUntil } from 'rxjs';
import { AuthState } from '../../core/auth/auth.state';
import {
  Barber,
  BarberRequest,
  BarberScheduleResponse,
  BarberTimeOff,
  BarberTimeOffRequest,
  ScheduleChangeRequest,
  SchedulePreviewResponse,
} from '../../types/api';
import { BarbersApi } from '../../core/api/barbers-api';
import { extractApiError } from '../../core/api/extract-api-error';
import { refreshResource, safeResourceValue } from '../../core/resource-utils';
import { SessionEvents } from '../../core/session-events';
import { ReferenceDataEvents } from '../../core/reference-data-events';
import {
  barberResponseListSchema,
  barberScheduleResponseSchema,
  barberTimeOffResponseListSchema,
} from '@taskflow/schemas';

@Injectable({ providedIn: 'root' })
export class BarberStore {
  private readonly barbersApi = inject(BarbersApi);
  private readonly authState = inject(AuthState);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly referenceData = inject(ReferenceDataEvents);

  private readonly barbersRefreshTick = signal(0);
  private readonly barbersResource = httpResource<Barber[]>(
    () => {
      if (!this.authState.isLoggedIn() || this.authState.role() !== 'ROLE_ADMIN') {
        return undefined;
      }
      this.barbersRefreshTick();
      return this.barbersApi.adminListUrl;
    },
    {
      defaultValue: [],
      parse: (raw) => barberResponseListSchema.parse(raw),
    },
  );

  /** Error-safe: an empty roster (never a throw) while loading or after a failed load. */
  readonly barbers = safeResourceValue<Barber[]>(this.barbersResource, []);
  readonly selectedBarberId = signal<number | null>(null);
  private readonly detailsShown = signal(false);

  private readonly timeOffRefreshTick = signal(0);
  private readonly timeOffsResource = httpResource<BarberTimeOff[]>(
    () => {
      if (
        !this.detailsShown() ||
        !this.authState.isLoggedIn() ||
        this.authState.role() !== 'ROLE_ADMIN'
      ) {
        return undefined;
      }
      const id = this.selectedBarberId();
      // Read so refreshResource() can restart a load that reload() would drop.
      this.timeOffRefreshTick();
      return id ? this.barbersApi.timeOffUrl(id) : undefined;
    },
    {
      defaultValue: [],
      parse: (raw) => barberTimeOffResponseListSchema.parse(raw),
    },
  );

  readonly timeOffs = safeResourceValue<BarberTimeOff[]>(this.timeOffsResource, []);

  private readonly scheduleRefreshTick = signal(0);
  private readonly scheduleResource = httpResource<BarberScheduleResponse | null>(
    () => {
      if (
        !this.detailsShown() ||
        !this.authState.isLoggedIn() ||
        this.authState.role() !== 'ROLE_ADMIN'
      ) {
        return undefined;
      }
      const id = this.selectedBarberId();
      this.scheduleRefreshTick();
      return id ? this.barbersApi.scheduleUrl(id) : undefined;
    },
    {
      defaultValue: null,
      parse: (raw) => barberScheduleResponseSchema.parse(raw),
    },
  );

  /** The selected barber's weekly hours and their revision (null while loading or failed). */
  readonly schedule = safeResourceValue<BarberScheduleResponse | null>(this.scheduleResource, null);
  readonly scheduleLoading = this.scheduleResource.isLoading;
  readonly scheduleError = computed(() =>
    this.scheduleResource.error() ? 'Could not load the weekly schedule.' : null,
  );

  readonly barbersLoading = this.barbersResource.isLoading;
  readonly barbersError = computed(() =>
    this.barbersResource.error() ? 'Could not load barbers.' : null,
  );

  readonly isLoading = computed(
    () => this.barbersResource.isLoading() || this.timeOffsResource.isLoading(),
  );

  readonly errorMessage = computed(() => {
    const barbersError = this.barbersError();
    if (barbersError) return barbersError;
    if (this.timeOffsResource.error()) return 'Could not load time off.';
    return null;
  });

  // Action-level error surfaced to the UI when a write (add time off) fails.
  // Separate from the read-only errorMessage so a transient write failure does
  // not mask a load error and vice-versa.
  readonly actionErrorMessage = signal<string | null>(null);
  readonly actionSuccessMessage = signal<string | null>(null);
  readonly isSaving = signal<boolean>(false);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    // Drop admin roster contact data, schedules, time-offs and banners across session boundaries,
    // and bump the refresh ticks so re-signing in after an expired session reloads cleanly.
    merge(this.sessionEvents.sessionEnded, this.sessionEvents.sessionStarted)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.selectedBarberId.set(null);
        this.barbersResource.set([]);
        this.timeOffsResource.set([]);
        this.scheduleResource.set(null);
        this.barbersRefreshTick.update((n) => n + 1);
        this.timeOffRefreshTick.update((n) => n + 1);
        this.scheduleRefreshTick.update((n) => n + 1);
        this.actionErrorMessage.set(null);
        this.actionSuccessMessage.set(null);
        this.isSaving.set(false);
      });
    effect(() => {
      if (!this.detailsShown()) return;
      const first = this.barbers()[0];
      if (first && !this.selectedBarberId()) {
        this.selectedBarberId.set(first.id);
      }
    });
  }

  /** The calendar needs only the roster; load barber details while Schedules is mounted. */
  showDetails(owner: DestroyRef): void {
    this.detailsShown.set(true);
    owner.onDestroy(() => {
      this.detailsShown.set(false);
      // The result of an action does not wait for the next visit.
      this.actionErrorMessage.set(null);
      this.actionSuccessMessage.set(null);
    });
  }

  loadBarbers(): void {
    refreshResource(this.barbersResource, this.barbersRefreshTick);
  }

  selectBarber(id: number): void {
    if (this.selectedBarberId() === id) return;
    this.selectedBarberId.set(id);
    this.actionErrorMessage.set(null);
    this.actionSuccessMessage.set(null);
  }

  loadTimeOffs(barberId: number): void {
    this.selectBarber(barberId);
    refreshResource(this.timeOffsResource, this.timeOffRefreshTick);
  }

  loadSchedule(): void {
    refreshResource(this.scheduleResource, this.scheduleRefreshTick);
  }

  previewTimeOff(
    barberId: number,
    request: BarberTimeOffRequest,
  ): Promise<SchedulePreviewResponse | null> {
    return this.runTimeOffAction(
      barberId,
      this.barbersApi.previewTimeOff(barberId, request),
      'Failed to preview time off. Please try again.',
    );
  }

  /** Returns true only when the server accepted the entry, so the caller can reset the form. */
  async addTimeOff(request: BarberTimeOffRequest, conflictCount = 0): Promise<boolean> {
    const barberId = this.selectedBarberId();
    if (!barberId) return false;
    const saved = await this.runTimeOffAction(
      barberId,
      this.barbersApi.addTimeOff(barberId, request),
      'Failed to add time off. Please try again.',
    );
    if (!saved) return false;
    if (this.selectedBarberId() === barberId) {
      const bookings = conflictCount === 1 ? 'booking' : 'bookings';
      this.actionSuccessMessage.set(
        conflictCount > 0
          ? `Time off added. ${conflictCount} ${bookings} cancelled.`
          : 'Time off added successfully.',
      );
      refreshResource(this.timeOffsResource, this.timeOffRefreshTick);
    }
    return true;
  }

  /** Returns true only when the server removed the entry. */
  async removeTimeOff(timeOffId: number): Promise<boolean> {
    const barberId = this.selectedBarberId();
    if (!barberId || this.isSaving()) return false;
    const removed = await this.runTimeOffAction(
      barberId,
      this.barbersApi.deleteTimeOff(barberId, timeOffId).pipe(map(() => true)),
      'Failed to remove time off. Please try again.',
    );
    if (this.selectedBarberId() === barberId) {
      if (removed) this.actionSuccessMessage.set('Time off removed.');
      // After a refusal too: it may have been removed elsewhere (404).
      refreshResource(this.timeOffsResource, this.timeOffRefreshTick);
    }
    return removed === true;
  }

  private async runTimeOffAction<T>(
    barberId: number,
    action: Observable<T>,
    fallback: string,
  ): Promise<T | null> {
    if (this.isSaving() || this.selectedBarberId() !== barberId) return null;
    const epoch = this.sessionEvents.epoch();
    this.actionErrorMessage.set(null);
    this.actionSuccessMessage.set(null);
    this.isSaving.set(true);
    try {
      const result = await firstValueFrom(action.pipe(takeUntilDestroyed(this.destroyRef)));
      return this.sessionEvents.epoch() === epoch ? result : null;
    } catch (err) {
      if (this.sessionEvents.epoch() === epoch && this.selectedBarberId() === barberId) {
        this.actionErrorMessage.set(this.extractError(err, fallback));
      }
      return null;
    } finally {
      if (this.sessionEvents.epoch() === epoch) this.isSaving.set(false);
    }
  }

  createBarber(request: BarberRequest): Promise<Barber | null> {
    if (this.isSaving()) return Promise.resolve(null);
    this.actionErrorMessage.set(null);
    this.isSaving.set(true);
    return new Promise((resolve) => {
      this.barbersApi
        .createBarber(request)
        .pipe(takeUntil(this.sessionEvents.sessionEnded), takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (created) => {
            this.isSaving.set(false);
            this.loadBarbers();
            this.selectBarber(created.id);
            this.actionSuccessMessage.set(`Barber ${created.name} added.`);
            // The booking flow's barber list and the shop's hours change with the roster.
            this.referenceData.notifyRosterChanged();
            resolve(created);
          },
          error: (err) => {
            this.isSaving.set(false);
            this.actionErrorMessage.set(
              this.extractError(err, 'Failed to create barber. Please try again.'),
            );
            resolve(null);
          },
          complete: () => resolve(null), // no answer: the session ended (a no-op after next)
        });
    });
  }

  /**
   * Counts the upcoming bookings a schedule change would cancel. A 409 means the schedule
   * changed meanwhile: it is reloaded, so the editor starts again from the current hours.
   */
  previewSchedule(
    barberId: number,
    request: ScheduleChangeRequest,
  ): Promise<SchedulePreviewResponse | null> {
    if (this.isSaving()) return Promise.resolve(null);
    this.actionErrorMessage.set(null);
    this.isSaving.set(true);
    return new Promise((resolve) => {
      this.barbersApi
        .previewSchedule(barberId, request)
        .pipe(takeUntil(this.sessionEvents.sessionEnded), takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.isSaving.set(false);
            resolve(res);
          },
          error: (err) => {
            this.isSaving.set(false);
            this.reportScheduleError(barberId, err, 'Failed to preview the schedule change.');
            resolve(null);
          },
          complete: () => resolve(null), // no answer: the session ended (a no-op after next)
        });
    });
  }

  /**
   * Saves a previewed schedule. The server refuses (409) when the schedule or the affected
   * bookings changed since the preview; the schedule is then reloaded for a fresh preview.
   */
  updateSchedule(
    barberId: number,
    request: ScheduleChangeRequest,
  ): Promise<BarberScheduleResponse | null> {
    if (this.isSaving()) return Promise.resolve(null);
    this.actionErrorMessage.set(null);
    this.isSaving.set(true);
    return new Promise((resolve) => {
      this.barbersApi
        .updateSchedule(barberId, request)
        .pipe(takeUntil(this.sessionEvents.sessionEnded), takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.isSaving.set(false);
            if (this.selectedBarberId() === barberId) {
              this.actionSuccessMessage.set('Weekly schedule updated.');
              this.scheduleResource.set(res);
            }
            // The shop's opening hours derive from the schedules.
            this.referenceData.notifyRosterChanged();
            resolve(res);
          },
          error: (err) => {
            this.isSaving.set(false);
            this.reportScheduleError(barberId, err, 'Failed to update the weekly schedule.');
            resolve(null);
          },
          complete: () => resolve(null), // no answer: the session ended (a no-op after next)
        });
    });
  }

  private reportScheduleError(barberId: number, err: unknown, fallback: string): void {
    if (this.selectedBarberId() !== barberId) return;
    this.actionErrorMessage.set(this.extractError(err, fallback));
    if ((err as { status?: number } | null)?.status === 409) this.loadSchedule();
  }

  private extractError(err: unknown, fallback: string): string {
    return extractApiError(err, fallback);
  }
}
