import { Injectable, inject, signal } from '@angular/core';
import { Observable, Subject, finalize, firstValueFrom, takeUntil, tap } from 'rxjs';
import { AppointmentsApi } from '../../core/api/appointments-api';
import { SessionEvents } from '../../core/session-events';
import { FlashMessages } from '../../core/ui/flash-messages';
import { AdminEventsService } from './admin-events.service';
import { AppointmentStore } from './appointment.store';

/** How many approvals a bulk approve has in flight at once. */
const BULK_CONCURRENCY = 4;

/** The part of a booking an action needs. */
export interface ActionTarget {
  id: number;
  status: string;
}

/**
 * What the owner can do to a booking: approve, deny, cancel, or approve many. Shared by the
 * appointment list and the calendar, so both show the same banners, lock a booking while its
 * request is in flight (a double click sends one request), and refresh the list afterwards.
 * {@link changed} tells a view that keeps its own copy (the calendar) to reload.
 */
@Injectable({ providedIn: 'root' })
export class AppointmentActions {
  private readonly api = inject(AppointmentsApi);
  private readonly store = inject(AppointmentStore);
  private readonly events = inject(AdminEventsService);
  private readonly flash = inject(FlashMessages);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly changedSubject = new Subject<void>();

  /** Bookings with a request in flight. */
  readonly pendingIds = signal<ReadonlySet<number>>(new Set());
  /** Emits after any booking was changed by an action here. */
  readonly changed = this.changedSubject.asObservable();

  approve(id: number): void {
    if (!this.lock(id)) return;
    this.send(id, this.api.updateAppointmentStatus(id, 'APPROVED')).subscribe({
      next: () => {
        this.flash.showSuccess('Appointment APPROVED! Client notification email queued.');
        this.reload();
      },
      // 409 = invalid transition / conflict: the server's message says why.
      error: (err) => this.flash.reportActionError(err, 'Failed to approve appointment.'),
    });
  }

  /**
   * Declines a booking. An approved one asks first: the customer was already told it is confirmed,
   * and the button sits next to the ones for pending bookings.
   */
  deny({ id, status }: ActionTarget): void {
    if (this.pendingIds().has(id)) return;
    if (
      status === 'APPROVED' &&
      !confirm(
        'This booking is already approved and the customer has been told. Decline it anyway? The time slot is released and the customer is notified.',
      )
    ) {
      return;
    }
    if (!this.lock(id)) return;
    this.send(id, this.api.updateAppointmentStatus(id, 'DENIED')).subscribe({
      next: () => {
        this.flash.showSuccess('Appointment DECLINED. Client notification email queued.');
        this.reload();
      },
      error: (err) => this.flash.reportActionError(err, 'Failed to decline appointment.'),
    });
  }

  /** Cancels a pending or approved booking after the owner confirms. */
  cancel(appointment: ActionTarget): void {
    if (
      this.pendingIds().has(appointment.id) ||
      (appointment.status !== 'PENDING' && appointment.status !== 'APPROVED')
    ) {
      return;
    }
    if (!confirm('Are you sure you want to cancel this booking?')) return;
    if (!this.lock(appointment.id)) return;

    this.send(appointment.id, this.api.deleteAppointment(appointment.id)).subscribe({
      next: () => {
        this.flash.showSuccess('Booking cancelled.');
        // If this emptied the last page, AppointmentStore steps back by itself.
        this.reload();
      },
      error: (err) => this.flash.reportActionError(err, 'Failed to cancel booking.'),
    });
  }

  /**
   * Approves each booking through the per-booking endpoint, `BULK_CONCURRENCY` at a time. Each one
   * succeeds or fails on its own (another request may have taken the slot or changed the status),
   * so one failure never stops the rest. Bookings already in flight are skipped. The caller
   * reports the outcome; there is none (an empty list) once the session has ended, and what was
   * not sent by then is not sent.
   */
  async approveMany(ids: readonly number[]): Promise<{ id: number; error: unknown }[]> {
    const targets = ids.filter((id) => this.lock(id));
    const results: { id: number; error: unknown }[] = [];
    let next = 0;
    const epoch = this.sessionEvents.epoch();
    const sessionOver = () => this.sessionEvents.epoch() !== epoch;
    const worker = async (): Promise<void> => {
      while (next < targets.length) {
        const id = targets[next++]!;
        if (sessionOver()) {
          this.unlock(id);
          continue;
        }
        try {
          await firstValueFrom(this.send(id, this.api.updateAppointmentStatus(id, 'APPROVED')));
          results.push({ id, error: null });
        } catch (error) {
          results.push({ id, error });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, targets.length) }, worker));
    if (sessionOver()) return [];
    if (results.length > 0) this.reload();
    return results;
  }

  /**
   * Bookings were changed in this tab by something other than these actions: time off or new
   * weekly hours cancel the conflicting ones on the server. The list and the calendar reload as
   * after an action; neither may rely on the event stream, which can be paused in this tab.
   */
  changedHere(): void {
    this.reload();
  }

  private reload(): void {
    this.store.changedHere();
    this.changedSubject.next();
  }

  /**
   * The request that changes booking `id` (locked by the caller): unlocked once it settles, and the
   * event stream told to drop the echo of this change, since {@link reload} already covers it. An
   * answer that arrives after the session ended is dropped: its banner would greet the next user.
   */
  private send<T>(id: number, request: Observable<T>): Observable<T> {
    const settle = this.events.expectOwnChange(id);
    return request.pipe(
      takeUntil(this.sessionEvents.sessionEnded),
      tap({ next: () => settle(true), error: () => settle(false) }),
      finalize(() => {
        settle(false);
        this.unlock(id);
      }),
    );
  }

  private lock(id: number): boolean {
    if (this.pendingIds().has(id)) return false;
    this.pendingIds.update((ids) => new Set([...ids, id]));
    return true;
  }

  private unlock(id: number): void {
    this.pendingIds.update((ids) => {
      const remaining = new Set(ids);
      remaining.delete(id);
      return remaining;
    });
  }
}
