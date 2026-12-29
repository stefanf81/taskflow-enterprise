import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthState } from '../../core/auth/auth.state';
import { EmailVerification } from './email-verification';

/** Issue #215: the customer proves the account's address with the e-mailed 6-digit code. */
describe('EmailVerification', () => {
  let fixture: ComponentFixture<EmailVerification>;
  let http: HttpTestingController;
  let auth: AuthState;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EmailVerification],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthState);
    auth.applyRole('ROLE_CUSTOMER', 'jane@example.com', false);
    fixture = TestBed.createComponent(EmailVerification);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  const element = () => fixture.nativeElement as HTMLElement;

  function enter(code: string): void {
    const input = element().querySelector<HTMLInputElement>('#verification-code')!;
    input.value = code;
    input.dispatchEvent(new Event('input'));
    element().querySelector('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
  }

  function clickResend(): void {
    const resend = [...element().querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Send a new code'),
    )!;
    resend.click();
    fixture.detectChanges();
  }

  it('names the address and says how to get a code, without claiming one was sent', () => {
    const text = element().querySelector('p')?.textContent?.replace(/\s+/g, ' ');
    expect(text).toContain('made with jane@example.com, enter the 6-digit code');
    // An account from before the check was never sent a code (ADR-025).
    expect(text).toContain('16-character recovery code');
    expect(text).toContain('Send a new code');
    expect(text).not.toContain('We sent');
    expect(element().querySelector('#verification-code')?.getAttribute('autocomplete')).toBe(
      'one-time-code',
    );
  });

  it('checks the format before asking the server', () => {
    enter('12a4');

    expect(element().querySelector('app-alert')?.textContent).toContain('6-digit code');
    http.expectNone('/api/v1/auth/verify-email');
  });

  it('marks the session verified when the code is accepted', () => {
    enter(' 123456 ');

    const req = http.expectOne('/api/v1/auth/verify-email');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ code: '123456' });
    req.flush(null, { status: 204, statusText: 'No Content' });

    expect(auth.emailVerified()).toBe(true);
  });

  it('submits the recovery code using the same verification endpoint', () => {
    const input = element().querySelector<HTMLInputElement>('#verification-code')!;
    expect(input.hasAttribute('maxlength')).toBe(false);
    enter(' ABCDefgh-1234_XY ');

    const req = http.expectOne('/api/v1/auth/verify-email');
    expect(req.request.body).toEqual({ code: 'ABCDefgh-1234_XY' });
    req.flush(null, { status: 204, statusText: 'No Content' });
    expect(auth.emailVerified()).toBe(true);
  });

  it("shows the server's answer for a wrong code and stays unverified", () => {
    enter('000000');

    http
      .expectOne('/api/v1/auth/verify-email')
      .flush(
        { message: 'The code is not valid. Check it, or request a new one.' },
        { status: 400, statusText: 'Bad Request' },
      );
    fixture.detectChanges();

    expect(element().querySelector('app-alert')?.textContent).toContain('The code is not valid');
    expect(auth.emailVerified()).toBe(false);
  });

  it('sends a new code, and says so when one was sent too recently', () => {
    clickResend();
    http
      .expectOne('/api/v1/auth/verify-email/resend')
      .flush(null, { status: 202, statusText: 'Accepted' });
    fixture.detectChanges();
    expect(element().querySelector('app-alert')?.textContent).toContain(
      'A new short code is on its way',
    );

    clickResend();
    http
      .expectOne('/api/v1/auth/verify-email/resend')
      .flush(
        { message: 'A code was sent less than a minute ago.' },
        { status: 429, statusText: 'Too Many Requests' },
      );
    fixture.detectChanges();
    expect(element().querySelector('app-alert')?.textContent).toContain('less than a minute ago');
  });
});
