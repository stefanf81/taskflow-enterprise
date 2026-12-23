import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { extractApiError } from '../../../core/api/extract-api-error';
import { FlashMessages } from '../../../core/ui/flash-messages';
import { Button } from '../../../core/ui/button';
import { EmptyState } from '../../../core/ui/empty-state';
import { Icon } from '../../../core/ui/icon';
import { calendarIcon } from '../../../core/ui/icons/calendar';
import { mailIcon } from '../../../core/ui/icons/mail';
import { phoneIcon } from '../../../core/ui/icons/phone';
import { scissorsIcon } from '../../../core/ui/icons/scissors';
import { searchIcon } from '../../../core/ui/icons/search';
import { xIcon } from '../../../core/ui/icons/x';
import { SegmentedControl, SegmentOption } from '../../../core/ui/segmented-control';
import { StatusBadge } from '../../../core/ui/status-badge';
import { AdminStats } from './admin-stats';
import { AppointmentActions } from '../appointment-actions';
import { AppointmentStore } from '../appointment.store';
import { ShopClock } from '../../../core/shop-clock';
import {
  formatTime12Hour,
  formatLocalDate,
  isOverdue,
  isSlotInPast,
  toLocalDateString,
} from '../../../core/time-utils';

/** Owner dashboard · appointments tab (list, filter, search, approve/deny/cancel, bulk approve). */
@Component({
  selector: 'app-admin-appointments-tab',
  imports: [AdminStats, Button, EmptyState, Icon, SegmentedControl, StatusBadge],
  templateUrl: './admin-appointments-tab.html',
})
export class AdminAppointmentsTab {
  private readonly actions = inject(AppointmentActions);
  private readonly store = inject(AppointmentStore);
  private readonly flash = inject(FlashMessages);
  private readonly shopClock = inject(ShopClock);

  readonly appointments = this.store.appointments;
  protected readonly searchQuery = this.store.searchQuery;
  readonly selectedFilter = this.store.selectedFilter;
  readonly currentPage = this.store.currentPage;
  readonly totalPages = this.store.totalPages;
  protected readonly isLoading = this.store.isLoading;
  protected readonly loadErrorMessage = this.store.loadErrorMessage;
  protected readonly pendingIds = this.actions.pendingIds;

  /** Ticked bookings. Only ones still pending and on screen count (see `selectedPending`). */
  protected readonly selectedIds = signal<ReadonlySet<number>>(new Set());
  protected readonly isBulkApproving = signal(false);
  /**
   * The bookings Approve is offered for. Not one that has started, which the server always refuses.
   * It follows the clock's minutes, but publishes (and so re-renders the rows) only a changed set.
   */
  protected readonly approvableIds = computed<ReadonlySet<number>>(
    () => {
      const now = this.shopMinute();
      return new Set(
        this.appointments()
          .filter(
            ({ status, bookingDate, bookingTime }) =>
              (status === 'PENDING' || status === 'DENIED') &&
              !isSlotInPast(bookingDate, bookingTime, now),
          )
          .map((appt) => appt.id),
      );
    },
    { equal: (a, b) => a.size === b.size && [...a].every((id) => b.has(id)) },
  );
  protected readonly pendingOnPage = computed(() =>
    this.appointments().filter(
      (appt) => appt.status === 'PENDING' && this.approvableIds().has(appt.id),
    ),
  );
  /** The ticked bookings that can still be approved: a refresh may have changed or dropped some. */
  private readonly selectedPending = computed(() => {
    const selected = this.selectedIds();
    return this.pendingOnPage().filter((appt) => selected.has(appt.id));
  });
  protected readonly selectedCount = computed(() => this.selectedPending().length);
  protected readonly someSelected = computed(() => this.selectedCount() > 0);
  protected readonly allPendingSelected = computed(
    () => this.pendingOnPage().length > 0 && this.selectedCount() === this.pendingOnPage().length,
  );
  protected readonly filters: readonly SegmentOption<string>[] = [
    { value: 'all', label: 'All' },
    { value: 'pending', label: 'Pending' },
    { value: 'approved', label: 'Approved' },
    { value: 'overdue', label: 'Overdue' },
    { value: 'denied', label: 'Denied' },
    { value: 'cancelled', label: 'Cancelled' },
  ];
  protected readonly icons = {
    calendar: calendarIcon,
    mail: mailIcon,
    phone: phoneIcon,
    scissors: scissorsIcon,
    search: searchIcon,
    x: xIcon,
  };

  private readonly shopMinute = computed(() => this.shopClock.now());
  /**
   * The shop's clock, read once for all rows: a reading formats the shop's time zone, and the
   * template asks up to four times per row. It changes only with the shop's date, which is all
   * {@link isOverdue} looks at, so the clock's minute ticks do not re-render the list.
   */
  private readonly shopNow = computed(() => this.shopMinute(), {
    equal: (a, b) => toLocalDateString(a) === toLocalDateString(b),
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    // The list and its stats load, and follow the event stream, only while this section is shown.
    this.store.show(destroyRef);
    // Without the ticks a tab left open would keep yesterday's date.
    this.shopClock.watch(destroyRef);
  }

  setFilter(filter: string): void {
    this.store.setFilter(filter);
  }

  protected onSearchChange(value: string): void {
    this.store.onSearchChange(value);
  }

  protected nextPage(): void {
    this.store.nextPage();
  }

  protected prevPage(): void {
    this.store.prevPage();
  }

  protected firstPage(): void {
    this.store.setPage(0);
  }

  loadAppointments(): void {
    this.store.refresh();
  }

  protected toggleSelected(id: number): void {
    this.selectedIds.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected toggleAllPending(): void {
    this.selectedIds.set(
      this.allPendingSelected() ? new Set() : new Set(this.pendingOnPage().map((appt) => appt.id)),
    );
  }

  /**
   * Approves every ticked booking, a few at a time. The outcome goes to the banner: how many went
   * through, and the server's reason for the first failure.
   */
  protected approveSelected(): void {
    const ids = this.selectedPending()
      .map((appt) => appt.id)
      .filter((id) => !this.pendingIds().has(id));
    if (ids.length === 0 || this.isBulkApproving()) return;
    this.isBulkApproving.set(true);

    void this.actions.approveMany(ids).then((results) => {
      this.isBulkApproving.set(false);
      if (results.length === 0) return; // the session ended
      const failed = results.filter((result) => result.error !== null);
      const approved = results.length - failed.length;
      // Whatever was ticked is dealt with: approved ones are no longer pending, and a failed
      // one is better ticked again on purpose than retried blindly.
      this.selectedIds.set(new Set());
      if (failed.length === 0) {
        this.flash.showSuccess(
          `${approved} ${approved === 1 ? 'appointment' : 'appointments'} APPROVED! Client notification emails queued.`,
        );
      } else if ((failed[0]!.error as { status?: number } | null)?.status !== 401) {
        // The server's reason for the first failure (e.g. "slot already taken") follows the count.
        const reason = extractApiError(failed[0]!.error, 'Please try again.');
        this.flash.errorMessage.set(
          approved === 0
            ? `None of the ${results.length} selected appointments could be approved. ${reason}`
            : `Approved ${approved} of ${results.length}; ${failed.length} could not be approved. ${reason}`,
        );
      }
    });
  }

  approveAppointment(id: number): void {
    this.actions.approve(id);
  }

  denyAppointment(id: number): void {
    const appointment = this.appointments().find((item) => item.id === id);
    if (appointment) this.actions.deny(appointment);
  }

  cancelAppointment(id: number): void {
    const appointment = this.appointments().find((item) => item.id === id);
    if (appointment) this.actions.cancel(appointment);
  }

  isOverdue(appt: { bookingDate?: string } | string): boolean {
    // "Before today" in the shop's calendar, as the server's OVERDUE filter decides it.
    return isOverdue(appt, this.shopNow());
  }

  formatTime12Hour(time24: string): string {
    return formatTime12Hour(time24);
  }

  protected formatLocalDate(dateStr: string): string {
    return formatLocalDate(dateStr);
  }
}
