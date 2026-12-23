import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthState } from '../../core/auth/auth.state';
import { injectSignOut } from '../../core/auth/sign-out';
import { CustomerStore } from '../../core/customer/customer.store';
import { FlashMessages } from '../../core/ui/flash-messages';
import { ReschedulePicker, RescheduleSelection } from '../../core/ui/reschedule-picker';
import { Alert } from '../../core/ui/alert';
import { Button } from '../../core/ui/button';
import { EmptyState } from '../../core/ui/empty-state';
import { Icon } from '../../core/ui/icon';
import { calendarIcon } from '../../core/ui/icons/calendar';
import { circleUserIcon } from '../../core/ui/icons/circle-user';
import { downloadIcon } from '../../core/ui/icons/download';
import { PageHeader } from '../../core/ui/page-header';
import { StatusBadge } from '../../core/ui/status-badge';
import { isCustomerCancellable } from '@taskflow/domain';
import { ShopClock } from '../../core/shop-clock';
import { formatTime12Hour, formatLocalDate } from '../../core/time-utils';
import { EmailVerification } from './email-verification';

/**
 * Lazy-loaded Customer dashboard (route: /customer). Extracted from the monolithic
 * App shell so it is no longer part of the initial JS bundle (P1 route-level
 * code splitting). Its list lives in CustomerStore; action messages use the app-wide banner
 * (FlashMessages).
 */
@Component({
  selector: 'app-customer-portal',
  imports: [
    RouterLink,
    ReschedulePicker,
    Alert,
    Button,
    EmailVerification,
    EmptyState,
    Icon,
    PageHeader,
    StatusBadge,
  ],
  templateUrl: './customer-portal.html',
})
export class CustomerPortal {
  private readonly flash = inject(FlashMessages);
  private readonly signOut = injectSignOut();
  readonly customerStore = inject(CustomerStore);
  protected readonly auth = inject(AuthState);
  protected readonly icons = {
    calendar: calendarIcon,
    circleUser: circleUserIcon,
    download: downloadIcon,
  };
  private readonly shopClock = inject(ShopClock);

  constructor() {
    // Cancel and Reschedule disappear once a booking has started: keep "now" moving while the
    // page is open (every minute, and when the tab is shown again).
    this.shopClock.watch(inject(DestroyRef));
  }
  private readonly router = inject(Router);

  readonly errorMessage = this.flash.errorMessage;
  protected readonly successMessage = this.flash.successMessage;
  readonly cancelErrorMessage = this.customerStore.cancelErrorMessage;
  protected readonly isLoading = this.customerStore.isLoading;
  protected readonly loadErrorMessage = this.customerStore.loadErrorMessage;
  protected readonly currentPage = this.customerStore.currentPage;
  protected readonly totalPages = this.customerStore.totalPages;
  /** The booking whose reschedule picker is open (one at a time), or null. */
  protected readonly reschedulingPublicId = signal<string | null>(null);
  /** Raised when a move is refused, so the open picker asks for its day again. */
  protected readonly recheckSlots = signal(0);

  protected openReschedule(publicId: string): void {
    this.reschedulingPublicId.set(publicId);
  }

  protected closeReschedule(): void {
    this.reschedulingPublicId.set(null);
  }

  protected async submitReschedule(publicId: string, slot: RescheduleSelection): Promise<void> {
    const ok = await this.customerStore.rescheduleAppointment(
      publicId,
      slot.bookingDate,
      slot.bookingTime,
    );
    if (!ok) {
      // Most often the slot was taken meanwhile: show the day as it is now.
      this.recheckSlots.update((n) => n + 1);
      return;
    }
    this.reschedulingPublicId.set(null);
    this.flash.showSuccess('Appointment moved. It is pending the shop’s confirmation again.');
  }

  protected loadAppointments(): void {
    this.customerStore.loadAppointments();
  }

  protected nextPage(): void {
    this.customerStore.nextPage();
  }

  protected prevPage(): void {
    this.customerStore.prevPage();
  }

  /**
   * Only an upcoming PENDING or APPROVED booking gets a Cancel button, the rule the server applies
   * (denied and cancelled bookings are final; one that has started can no longer be cancelled).
   */
  protected isCancellable(appt: {
    status: string;
    bookingDate: string;
    bookingTime: string;
  }): boolean {
    return isCustomerCancellable(appt, this.shopClock.now());
  }

  formatTime12Hour(time24: string): string {
    return formatTime12Hour(time24);
  }

  /** Tells one booking's buttons from the next one's in their accessible names. */
  protected describe(appt: {
    serviceType: string;
    bookingDate: string;
    bookingTime: string;
  }): string {
    return `${appt.serviceType}, ${formatLocalDate(appt.bookingDate)} at ${formatTime12Hour(appt.bookingTime)}`;
  }

  protected formatLocalDate(dateStr: string): string {
    return formatLocalDate(dateStr);
  }

  /** Navigates away only once the server confirmed the sign-out; on failure the error banner shows. */
  async onLogout(): Promise<void> {
    if (await this.signOut()) {
      await this.router.navigateByUrl('');
    }
  }
}
