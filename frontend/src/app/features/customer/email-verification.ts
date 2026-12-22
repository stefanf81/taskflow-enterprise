import { Component, DestroyRef, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { verifyEmailSchema } from '@taskflow/schemas';
import { AuthApi } from '../../core/api/auth-api';
import { extractApiError } from '../../core/api/extract-api-error';
import { AuthState } from '../../core/auth/auth.state';
import { Alert } from '../../core/ui/alert';
import { Button } from '../../core/ui/button';

/**
 * Customer portal · shown instead of the booking list until the account has proven its e-mail
 * address (issue #215). Bookings are found by that address, so the server keeps them back until the
 * 6-digit code from the registration e-mail is entered here. A new code can be requested once a
 * minute.
 */
@Component({
  selector: 'app-email-verification',
  imports: [Alert, Button],
  template: `
    <section class="card p-6 space-y-4" aria-labelledby="verify-heading">
      <div class="space-y-1">
        <h2 id="verify-heading" class="text-white font-bold text-lg">Confirm your email address</h2>
        <p class="text-sm text-zinc-400 font-light">
          To see and manage the bookings made with
          <strong class="text-zinc-200">{{ auth.username() }}</strong>, enter the 6-digit code from
          our email. No code yet, or is it more than 15 minutes old? Choose “Send a new code”.
        </p>
      </div>

      @if (notice(); as message) {
        <app-alert tone="success" dismissible (dismissed)="notice.set(null)">{{
          message
        }}</app-alert>
      }
      @if (error(); as message) {
        <app-alert tone="error" dismissible (dismissed)="error.set(null)">{{ message }}</app-alert>
      }

      <form class="flex flex-wrap items-end gap-3" novalidate (submit)="verify($event)">
        <div class="form-group">
          <label for="verification-code" class="form-label">Verification code</label>
          <input
            id="verification-code"
            class="form-control w-40 tracking-widest"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="6"
            [disabled]="busy()"
            [value]="code()"
            (input)="code.set($any($event.target).value)"
          />
        </div>
        <button type="submit" appButton [disabled]="busy()">
          {{ busy() ? 'Checking…' : 'Confirm' }}
        </button>
        <button type="button" appButton="secondary" [disabled]="busy()" (click)="resend()">
          Send a new code
        </button>
      </form>
    </section>
  `,
})
export class EmailVerification {
  private readonly api = inject(AuthApi);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly auth = inject(AuthState);

  /** Emitted once the code was accepted. */
  readonly verified = output<void>();

  protected readonly code = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  protected verify(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    const parsed = verifyEmailSchema.safeParse({ code: this.code() });
    if (!parsed.success) {
      this.error.set(parsed.error.issues[0]?.message ?? 'Enter the 6-digit code from the email');
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.api
      .verifyEmail(parsed.data.code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.auth.markEmailVerified();
          this.verified.emit();
        },
        error: (err) => {
          this.busy.set(false);
          this.error.set(extractApiError(err, 'The code could not be checked. Please try again.'));
        },
      });
  }

  protected resend(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.api
      .resendVerificationCode()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.code.set('');
          this.notice.set('A new code is on its way. It replaces the previous one.');
        },
        error: (err) => {
          this.busy.set(false);
          this.error.set(extractApiError(err, 'A new code could not be sent. Please try again.'));
        },
      });
  }
}
