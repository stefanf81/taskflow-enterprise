import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { email, form, max, min, required, FormField } from '@angular/forms/signals';
import { merge } from 'rxjs';
import { AppointmentsApi } from '../../../core/api/appointments-api';
import { ReviewsApi } from '../../../core/api/reviews-api';
import { extractApiError } from '../../../core/api/extract-api-error';
import { normalizePublicId } from '@taskflow/domain';
import { rescheduleAvailabilityRequestSchema } from '@taskflow/schemas';
import { SessionEvents } from '../../../core/session-events';
import { Alert } from '../../../core/ui/alert';
import { ReschedulePicker, RescheduleSelection } from '../../../core/ui/reschedule-picker';
import { ReviewStore } from '../../../core/reviews/review.store';
import { formatLocalDate, formatTime12Hour } from '../../../core/time-utils';
import { calendarXIcon } from '../../../core/ui/icons/calendar-x';
import { repeatIcon } from '../../../core/ui/icons/repeat';
import { starIcon } from '../../../core/ui/icons/star';
import { Icon } from '../../../core/ui/icon';
import { Button } from '../../../core/ui/button';

/** Model shape for the "Cancel my booking" Signal Form. */
interface CancelFormModel {
  publicId: string;
  email: string;
}

/** Model shape for the "Leave a review" Signal Form. */
interface ReviewFormModel {
  publicId: string;
  email: string;
  rating: number;
  comment: string;
}

type FormName = 'cancel' | 'reschedule' | 'review';

/** What a form's last attempt led to. */
interface FormResult {
  tone: 'error' | 'success';
  message: string;
}

/**
 * Standalone Post-Booking Actions component.
 *
 * Contains the "Secure Booking Cancellation" and "Submit a Review" forms
 * that appear well below the fold on the guest landing page. Designed for
 * @defer (on idle; on viewport; hydrate on idle) to keep initial bundle size small.
 *
 * Uses Signal Forms (`@angular/forms/signals`) like the booking wizard: one signal-backed model per
 * form, with each input bound via `[formField]`. Touched and invalid state comes from the field
 * accessors (`form.field().invalid()`, `form.field().touched()`).
 *
 * Each form shows its own result: the app-wide banner (`FlashMessages`) is rendered in the booking
 * wizard, far above these forms and off screen.
 */
@Component({
  selector: 'app-post-booking-actions',
  imports: [FormField, ReschedulePicker, Icon, Button, Alert],
  template: `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-8 mt-8">
      <!-- Interactive secure self-service cancellation portal -->
      <section class="card p-8">
        <h2 class="text-lg font-black text-zinc-100 tracking-tight mb-2 flex items-center gap-2">
          <span class="text-rose-500"><app-icon [icon]="icons.calendarX" /></span> Secure Booking
          Cancellation
        </h2>
        <p class="text-xs text-zinc-400 font-light leading-relaxed mb-6">
          Need to cancel your reservation? Provide your Booking ID and Email below to delete your
          scheduled slot instantly from our calendar:
        </p>

        <!-- Never put verification data in the URL, even before hydration. -->
        <form method="post" (submit)="$event.preventDefault(); onCancel()" class="space-y-4">
          <div class="flex flex-col gap-4">
            <div class="form-group flex flex-col gap-1.5">
              <label
                for="cancelBookingId"
                class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
                >Booking ID <span class="required">*</span></label
              >
              <input
                type="text"
                id="cancelBookingId"
                autocomplete="off"
                autocapitalize="none"
                spellcheck="false"
                [formField]="cancelForm.publicId"
                placeholder="e.g., 8f8d9b..."
                class="form-control"
                [attr.aria-invalid]="
                  cancelForm.publicId().touched() && cancelForm.publicId().invalid() ? 'true' : null
                "
                [attr.aria-describedby]="
                  cancelForm.publicId().touched() && cancelForm.publicId().invalid()
                    ? 'cancelBookingId-error'
                    : null
                "
              />
              <span
                id="cancelBookingId-error"
                class="text-rose-400 text-sm"
                [class.block]="cancelForm.publicId().invalid() && cancelForm.publicId().touched()"
                [class.hidden]="
                  !(cancelForm.publicId().invalid() && cancelForm.publicId().touched())
                "
              >
                Booking ID is required.
              </span>
            </div>
            <div class="form-group flex flex-col gap-1.5">
              <label
                for="cancelEmail"
                class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
                >Verification Email <span class="required">*</span></label
              >
              <input
                type="email"
                id="cancelEmail"
                autocomplete="email"
                [formField]="cancelForm.email"
                placeholder="e.g., john@example.com"
                class="form-control"
                [attr.aria-invalid]="
                  cancelForm.email().touched() && cancelForm.email().invalid() ? 'true' : null
                "
                [attr.aria-describedby]="
                  cancelForm.email().touched() && cancelForm.email().invalid()
                    ? 'cancelEmail-error'
                    : null
                "
              />
              <span
                id="cancelEmail-error"
                class="text-rose-400 text-sm"
                [class.block]="cancelForm.email().invalid() && cancelForm.email().touched()"
                [class.hidden]="!(cancelForm.email().invalid() && cancelForm.email().touched())"
              >
                Valid email is required.
              </span>
            </div>
          </div>
          @if (results().cancel; as result) {
            <app-alert id="cancel-result" [tone]="result.tone">{{ result.message }}</app-alert>
          }
          <div class="flex justify-end pt-2">
            <button
              type="submit"
              appButton="danger"
              class="w-full sm:w-auto"
              [disabled]="isCancelling()"
            >
              {{ isCancelling() ? 'Cancelling...' : 'Cancel Reservation' }}
            </button>
          </div>
        </form>
      </section>

      <!-- Self-service reschedule: verified like the cancellation, the booking keeps its code. -->
      <section class="card p-8 md:order-last md:col-span-2">
        <h2 class="text-lg font-black text-zinc-100 tracking-tight mb-2 flex items-center gap-2">
          <span class="text-accent"><app-icon [icon]="icons.repeat" /></span> Reschedule a Booking
        </h2>
        <p class="text-xs text-zinc-400 font-light leading-relaxed mb-6">
          Need another time? Provide your Booking ID and Email, then pick a new slot. Your booking
          keeps its code, its barber and its service, and the shop confirms the new time again.
        </p>

        <form
          method="post"
          (submit)="$event.preventDefault(); onChooseNewTime()"
          class="grid grid-cols-1 sm:grid-cols-2 gap-4"
        >
          <div class="form-group flex flex-col gap-1.5">
            <label
              for="rescheduleBookingId"
              class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
              >Booking ID <span class="required">*</span></label
            >
            <input
              type="text"
              id="rescheduleBookingId"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              [formField]="rescheduleForm.publicId"
              placeholder="e.g., 8f8d9b..."
              class="form-control"
              [attr.aria-invalid]="
                rescheduleForm.publicId().touched() && rescheduleForm.publicId().invalid()
                  ? 'true'
                  : null
              "
              [attr.aria-describedby]="
                rescheduleForm.publicId().touched() && rescheduleForm.publicId().invalid()
                  ? 'rescheduleBookingId-error'
                  : null
              "
            />
            @if (rescheduleForm.publicId().touched() && rescheduleForm.publicId().invalid()) {
              <span id="rescheduleBookingId-error" class="text-rose-400 text-sm"
                >Booking ID is required.</span
              >
            }
          </div>
          <div class="form-group flex flex-col gap-1.5">
            <label
              for="rescheduleEmail"
              class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
              >Verification Email <span class="required">*</span></label
            >
            <input
              type="email"
              id="rescheduleEmail"
              autocomplete="email"
              [formField]="rescheduleForm.email"
              placeholder="e.g., john@example.com"
              class="form-control"
              [attr.aria-invalid]="
                rescheduleForm.email().touched() && rescheduleForm.email().invalid() ? 'true' : null
              "
              [attr.aria-describedby]="
                rescheduleForm.email().touched() && rescheduleForm.email().invalid()
                  ? 'rescheduleEmail-error'
                  : null
              "
            />
            @if (rescheduleForm.email().touched() && rescheduleForm.email().invalid()) {
              <span id="rescheduleEmail-error" class="text-rose-400 text-sm"
                >Valid email is required.</span
              >
            }
          </div>
          @if (!rescheduleTarget()) {
            <div class="sm:col-span-2 flex justify-end">
              <button type="submit" appButton="secondary" class="w-full sm:w-auto">
                Choose a new time
              </button>
            </div>
          }
        </form>
        @if (rescheduleTarget(); as target) {
          <app-reschedule-picker
            [publicId]="target.publicId"
            [email]="target.email"
            [saving]="isRescheduling()"
            [recheck]="recheckSlots()"
            (confirmed)="onReschedule($event)"
            (cancelled)="closePicker()"
          />
        }
        @if (results().reschedule; as result) {
          <app-alert id="reschedule-result" [tone]="result.tone" class="mt-4">{{
            result.message
          }}</app-alert>
        }
      </section>

      <!-- Interactive secure self-service review portal -->
      <section class="card p-8">
        <h2 class="text-lg font-black text-zinc-100 tracking-tight mb-2 flex items-center gap-2">
          <span class="text-amber-400"><app-icon [icon]="icons.star" /></span> Submit a Review
        </h2>
        <p class="text-xs text-zinc-400 font-light leading-relaxed mb-6">
          Did you enjoy your haircut? Provide your Booking ID to leave a public rating and review
          for your barber!
        </p>

        <form method="post" (submit)="$event.preventDefault(); onReview()" class="space-y-4">
          <div class="flex flex-col gap-4">
            <div class="form-group flex flex-col gap-1.5">
              <label
                for="reviewPublicId"
                class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
                >Booking ID <span class="required">*</span></label
              >
              <input
                type="text"
                id="reviewPublicId"
                autocomplete="off"
                autocapitalize="none"
                spellcheck="false"
                [formField]="reviewForm.publicId"
                placeholder="e.g., 8f8d9b..."
                class="form-control"
                [attr.aria-invalid]="
                  reviewForm.publicId().touched() && reviewForm.publicId().invalid() ? 'true' : null
                "
                [attr.aria-describedby]="
                  reviewForm.publicId().touched() && reviewForm.publicId().invalid()
                    ? 'reviewPublicId-error'
                    : null
                "
              />
              <span
                id="reviewPublicId-error"
                class="text-rose-400 text-sm"
                [class.block]="reviewForm.publicId().invalid() && reviewForm.publicId().touched()"
                [class.hidden]="
                  !(reviewForm.publicId().invalid() && reviewForm.publicId().touched())
                "
              >
                Booking ID is required.
              </span>
            </div>
            <div class="form-group flex flex-col gap-1.5">
              <label
                for="reviewEmail"
                class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
                >Verification Email <span class="required">*</span></label
              >
              <input
                type="email"
                id="reviewEmail"
                autocomplete="email"
                [formField]="reviewForm.email"
                placeholder="e.g., john@example.com"
                class="form-control"
                [attr.aria-invalid]="
                  reviewForm.email().touched() && reviewForm.email().invalid() ? 'true' : null
                "
                [attr.aria-describedby]="
                  reviewForm.email().touched() && reviewForm.email().invalid()
                    ? 'reviewEmail-error'
                    : null
                "
              />
              <span
                id="reviewEmail-error"
                class="text-rose-400 text-sm"
                [class.block]="reviewForm.email().invalid() && reviewForm.email().touched()"
                [class.hidden]="!(reviewForm.email().invalid() && reviewForm.email().touched())"
              >
                Valid email is required.
              </span>
            </div>
            <div class="form-group flex flex-col gap-1.5">
              <label
                for="reviewRating"
                class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
                >Rating (1-5) <span class="required">*</span></label
              >
              <input
                type="number"
                id="reviewRating"
                [formField]="reviewForm.rating"
                class="form-control"
                [attr.aria-invalid]="
                  reviewForm.rating().touched() && reviewForm.rating().invalid() ? 'true' : null
                "
                [attr.aria-describedby]="
                  reviewForm.rating().touched() && reviewForm.rating().invalid()
                    ? 'reviewRating-error'
                    : null
                "
              />
              <span
                id="reviewRating-error"
                class="text-rose-400 text-sm"
                [class.block]="reviewForm.rating().invalid() && reviewForm.rating().touched()"
                [class.hidden]="!(reviewForm.rating().invalid() && reviewForm.rating().touched())"
              >
                Rating between 1 and 5 is required.
              </span>
            </div>
            <div class="form-group flex flex-col gap-1.5">
              <label
                for="reviewComment"
                class="text-xs font-bold text-zinc-500 uppercase tracking-wider"
                >Comment (Optional)</label
              >
              <textarea
                id="reviewComment"
                [formField]="reviewForm.comment"
                placeholder="Great haircut!"
                class="form-control min-h-[60px]"
              ></textarea>
            </div>
          </div>
          @if (results().review; as result) {
            <app-alert id="review-result" [tone]="result.tone">{{ result.message }}</app-alert>
          }
          <div class="flex justify-end pt-2">
            <button type="submit" appButton class="w-full sm:w-auto" [disabled]="isReviewing()">
              {{ isReviewing() ? 'Submitting...' : 'Submit Review' }}
            </button>
          </div>
        </form>
      </section>
    </div>
  `,
})
export class PostBookingActionsComponent {
  protected readonly icons = {
    calendarX: calendarXIcon,
    repeat: repeatIcon,
    star: starIcon,
  };
  private readonly appointmentsApi = inject(AppointmentsApi);
  private readonly reviewsApi = inject(ReviewsApi);
  private readonly reviewStore = inject(ReviewStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The result shown in each form until its next attempt. */
  protected readonly results = signal<Partial<Record<FormName, FormResult>>>({});

  // One in-flight flag per form. Both used to share the booking wizard's submitting flag, so a
  // review in flight relabelled the wizard's button and whichever request finished first
  // re-enabled the other forms while theirs were still pending.
  protected readonly isCancelling = signal(false);
  protected readonly isReviewing = signal(false);

  // Two independent Signal Forms, each with its own validation rules and
  // lifecycle: a cancellation form (publicId + email both required) and a
  // review form (publicId, email, rating required; comment optional).
  readonly cancelModel = signal<CancelFormModel>({ publicId: '', email: '' });
  protected readonly cancelForm = form(this.cancelModel, (f) => {
    required(f.publicId);
    required(f.email);
    email(f.email);
  });

  protected readonly isRescheduling = signal(false);
  /** Raised when a move is refused, so the open picker asks for its day again. */
  protected readonly recheckSlots = signal(0);
  readonly rescheduleModel = signal<CancelFormModel>({ publicId: '', email: '' });
  protected readonly rescheduleForm = form(this.rescheduleModel, (f) => {
    required(f.publicId);
    required(f.email);
    email(f.email);
  });
  /**
   * The booking the open slot picker moves (normalized code, trimmed email), or null while it is
   * closed. Fixed when the picker opens, so its availability and the save name the same booking;
   * editing either field closes the picker.
   */
  protected readonly rescheduleTarget = linkedSignal<CancelFormModel, CancelFormModel | null>({
    source: this.rescheduleModel,
    computation: () => null,
  });

  readonly reviewModel = signal<ReviewFormModel>({
    publicId: '',
    email: '',
    rating: 5,
    comment: '',
  });
  protected readonly reviewForm = form(this.reviewModel, (f) => {
    required(f.publicId);
    required(f.email);
    email(f.email);
    required(f.rating);
    min(f.rating, 1);
    max(f.rating, 5);
  });

  constructor() {
    // A result belongs to the visitor who caused it (as in FlashMessages).
    const session = inject(SessionEvents);
    merge(session.sessionEnded, session.sessionStarted)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.results.set({}));
  }

  onCancel(): void {
    if (this.isCancelling()) return;
    const publicId = normalizePublicId(this.cancelModel().publicId);
    const email = this.cancelModel().email.trim();
    if (!publicId || !email || this.cancelForm().invalid()) {
      this.cancelForm().markAsTouched();
      this.showResult('cancel', 'error', 'Enter your Booking Code and a valid booking email.');
      return;
    }

    // As in the customer portal: a cancelled booking cannot be brought back.
    if (!confirm('Are you sure you want to cancel this reservation?')) return;

    this.clearResult('cancel');
    this.isCancelling.set(true);
    this.appointmentsApi
      .publicCancelAppointment(publicId, email)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isCancelling.set(false);
          this.showResult(
            'cancel',
            'success',
            'Reservation successfully cancelled. Your time slot has been released.',
          );
          this.cancelForm().reset({ publicId: '', email: '' });
        },
        error: (err) => {
          this.showResult(
            'cancel',
            'error',
            extractApiError(err, 'Verification failed. Please check your Booking Code and Email.'),
          );
          this.isCancelling.set(false);
        },
      });
  }

  onChooseNewTime(): void {
    const publicId = normalizePublicId(this.rescheduleModel().publicId);
    const email = this.rescheduleModel().email.trim();
    const emailValidation = rescheduleAvailabilityRequestSchema.shape.email.safeParse(email);
    if (!publicId || !email || !emailValidation.success || this.rescheduleForm().invalid()) {
      this.rescheduleForm().markAsTouched();
      this.showResult(
        'reschedule',
        'error',
        email && !emailValidation.success
          ? (emailValidation.error.issues[0]?.message ??
              'Enter your Booking Code and the email you booked with.')
          : 'Enter your Booking Code and the email you booked with.',
      );
      return;
    }
    this.clearResult('reschedule');
    this.rescheduleTarget.set({ publicId, email });
  }

  protected closePicker(): void {
    this.rescheduleTarget.set(null);
    this.clearResult('reschedule');
  }

  onReschedule(slot: RescheduleSelection): void {
    const target = this.rescheduleTarget();
    if (!target || this.isRescheduling()) return;

    this.clearResult('reschedule');
    this.isRescheduling.set(true);
    this.appointmentsApi
      .publicRescheduleAppointment(target.publicId, { email: target.email, ...slot })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (moved) => {
          this.isRescheduling.set(false);
          // Also closes the picker (see rescheduleTarget).
          this.rescheduleForm().reset({ publicId: '', email: '' });
          this.showResult(
            'reschedule',
            'success',
            `Booking moved to ${formatLocalDate(moved.bookingDate)} at ${formatTime12Hour(moved.bookingTime)}. The shop will confirm it again.`,
          );
        },
        error: (err) => {
          this.isRescheduling.set(false);
          // Most often the slot was taken meanwhile: show the day as it is now.
          this.recheckSlots.update((n) => n + 1);
          this.showResult(
            'reschedule',
            'error',
            extractApiError(
              err,
              'The booking could not be moved. Check your Booking Code and Email, or pick another time.',
            ),
          );
        },
      });
  }

  onReview(): void {
    if (this.isReviewing()) return;
    const publicId = normalizePublicId(this.reviewModel().publicId);
    const email = this.reviewModel().email.trim();
    if (!publicId || !email || this.reviewForm().invalid()) {
      this.reviewForm().markAsTouched();
      this.showResult(
        'review',
        'error',
        'Enter your Booking Code, a valid booking email and a rating from 1 to 5.',
      );
      return;
    }

    this.clearResult('review');
    this.isReviewing.set(true);
    this.reviewsApi
      .submitReview(publicId, {
        rating: this.reviewModel().rating,
        comment: this.reviewModel().comment,
        customerEmail: email,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isReviewing.set(false);
          this.showResult(
            'review',
            'success',
            'Thank you for your review! We appreciate your feedback.',
          );
          this.reviewStore.refreshRatings();
          this.reviewForm().reset({ publicId: '', email: '', rating: 5, comment: '' });
        },
        error: (err) => {
          this.isReviewing.set(false);
          this.showResult(
            'review',
            'error',
            extractApiError(
              err,
              'Failed to submit review. Ensure the code is correct and the appointment is completed.',
            ),
          );
        },
      });
  }

  /** Shows a form's result and brings it on screen: a closing picker or a long form can hide it. */
  private showResult(form: FormName, tone: FormResult['tone'], message: string): void {
    this.results.update((all) => ({ ...all, [form]: { tone, message } }));
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector(`#${form}-result`)
          ?.scrollIntoView?.({ block: 'nearest' }),
      { injector: this.injector },
    );
  }

  private clearResult(form: FormName): void {
    this.results.update((all) => ({ ...all, [form]: undefined }));
  }
}
