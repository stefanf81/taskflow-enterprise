import { DOCUMENT, Injectable, signal, inject, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import {
  Observable,
  catchError,
  finalize,
  firstValueFrom,
  map,
  of,
  shareReplay,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { LoginResponse } from '../../types/api';
import { AuthApi } from '../api/auth-api';
import { isServerRender } from '../platform';
import { SessionEvents } from '../session-events';
import { hasRenewableSession } from './session-hint';

/** The channel the tabs of this browser announce their sign-ins and sign-outs on. */
export const SESSION_CHANNEL = 'taskflow-session';

/** What a tab announces on {@link SESSION_CHANNEL}. */
export type SessionMessage =
  { type: 'signed-out' } | { type: 'signed-in'; role: string; username: string };

/** Notice shown (in the login modal) after a protected request found the session dead. */
export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.';

/**
 * Raised by {@link AuthState.renewSession} when a sign-in or sign-out in this tab overtook the
 * renewal: its answer, success or rejection, is about a session that no longer exists here.
 */
export class SessionChangedError extends Error {
  constructor() {
    super('The session changed while it was being renewed.');
    this.name = 'SessionChangedError';
  }
}

/** {@link AuthState.bootstrap} found no session to restore (no session hint cookie). */
export class NoSessionError extends Error {
  constructor() {
    super('No session to restore.');
    this.name = 'NoSessionError';
  }
}

/**
 * Whether a failed {@link AuthState.bootstrap} means "there is no session" (the server rejected
 * it, or the browser holds none), as opposed to "the session could not be checked right now".
 */
export function isNoSessionError(err: unknown): boolean {
  return err instanceof NoSessionError || statusOf(err) === 401;
}

/**
 * A1.2 — Single source of truth for the authenticated UI role.
 *
 * The role is held ONLY in memory (a signal). It is never read from, written to,
 * or trusted from `sessionStorage`/`localStorage`: a client could spoof a stored
 * role and at best reveal admin UI chrome, but the backend remains the real
 * enforcement boundary. After a page refresh the role is re-derived from the
 * server via `me()` (which reads the HttpOnly `access_token` cookie).
 */
@Injectable({ providedIn: 'root' })
export class AuthState {
  private readonly authApi = inject(AuthApi);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly role = signal<string>('');
  /** The authenticated principal's username (the customer's email); '' for guests. */
  readonly username = signal<string>('');
  readonly isLoggedIn = signal<boolean>(false);
  /**
   * Whether the account has proven its e-mail address (issue #215). The customer appointment
   * endpoints answer 403 until it has, so the portal asks for the code instead of loading them.
   * Always true for an admin.
   */
  readonly emailVerified = signal<boolean>(false);
  /** A "your session expired" notice waiting to be shown by the login modal. */
  readonly sessionNotice = signal<string | null>(null);
  /** Set when the landing page should open the login modal; the landing page resets it. */
  readonly loginPromptRequested = signal<boolean>(false);
  private bootstrapDone = signal<boolean>(false);
  private bootstrapVersion = 0;
  /** Open while this tab is signed in (see {@link followOtherTabs}); never on the server. */
  private channel: BroadcastChannel | null = null;
  private readonly inBrowser = !isServerRender();

  constructor() {
    this.followOtherTabs();

    // A 401 on a protected request (raised by the auth interceptor) means the
    // session died server-side (expiry, revocation, key rotation). Drop the
    // in-memory session AND take the user somewhere sensible: back to the
    // landing page with a notice and the login modal open. Only an authenticated
    // session can "expire"; a stray 401 for a guest is ignored.
    this.sessionEvents.unauthorized.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (!this.isLoggedIn()) return;
      this.clear();
      this.sessionNotice.set(SESSION_EXPIRED_MESSAGE);
      this.loginPromptRequested.set(true);
      void this.router.navigateByUrl('/');
    });
  }

  /**
   * Cached in-flight bootstrap observable. When the auth guard and the App
   * component both call `bootstrap()` during a hard refresh / deep-link, this
   * ensures only a single `me()` HTTP request is issued — both callers share
   * the same result. Reset to null once the bootstrap completes (success or
   * error) so a subsequent explicit `bootstrap()` (e.g. after re-login) starts
   * a fresh request.
   */
  private bootstrap$: Observable<string> | null = null;

  /**
   * Restore the role from the server using the session cookie. Safe to call repeatedly.
   *
   * `me()` is a PUBLIC request, so a guest's 401 is handled here (not by the
   * interceptor): it completes the bootstrap as "no session". Any other failure (offline, a
   * timeout, a 5xx) leaves the state untouched and the bootstrap open: the caller gets the
   * error, and the next call asks the server again. A result that
   * arrives after the state moved on (login, logout, clear) is ignored via
   * `bootstrapVersion`, so a slow `/me` can neither wipe a newer login nor
   * resurrect a signed-out session.
   */
  bootstrap(): Observable<string> {
    // Deduplicate concurrent calls: share a single in-flight request so the
    // auth guard and App.ngOnInit don't fire two `me()` calls on a deep-link.
    if (!this.bootstrap$) {
      // The server sets the readable session hint with every access cookie and keeps it for the
      // whole refresh session, so without it there is nothing to restore: asking /me would only
      // collect a 401, and every guest page load would spend one of the per-IP auth requests
      // that login and registration share. Same end state as the 401 path below.
      if (!hasRenewableSession() && !this.isLoggedIn()) {
        this.clear();
        return throwError(() => new NoSessionError());
      }
      const version = ++this.bootstrapVersion;
      this.bootstrap$ = this.authApi.me().pipe(
        // The access cookie expires long before the refresh session: a browser that can renew
        // is restored instead of being shown the guest page.
        catchError((err: unknown) =>
          statusOf(err) === 401 && hasRenewableSession()
            ? this.renewSession()
            : throwError(() => err),
        ),
        tap({
          next: (me: LoginResponse) => {
            if (version !== this.bootstrapVersion) return;
            this.setPrincipal(me.role, me.username, me.emailVerified);
            this.bootstrapDone.set(true);
            this.bootstrap$ = null;
          },
          error: (err: unknown) => {
            if (version !== this.bootstrapVersion) return;
            this.bootstrap$ = null;
            // Offline, a timeout, a 5xx or an unreadable answer says nothing about the session
            // (ADR-023: only a rejection ends one). Leave the bootstrap open, so the next guarded
            // navigation asks again instead of treating the user as a guest for the whole page.
            if (!isNoSessionError(err)) return;
            this.clear();
            this.bootstrapDone.set(true);
          },
        }),
        map((me: LoginResponse) => me.role),
        shareReplay(1),
      );
    }
    return this.bootstrap$;
  }

  private renewal: { epoch: number; result$: Observable<LoginResponse> } | null = null;

  /**
   * Renews the session with the HttpOnly refresh cookie: new access and refresh cookies, and the
   * principal restored like a bootstrap would (no "signed in" announcement, the session simply
   * continues). Single flight per tab and session ({@link SessionEvents.epoch}); another tab
   * renewing at the same moment is covered by the server's short reuse grace. A 403 means the
   * boot-time CSRF cookie has not arrived yet: fetch it and retry once. When a sign-in or
   * sign-out overtakes it, the renewal fails with {@link SessionChangedError} instead: neither
   * its principal nor its rejection may touch the session that replaced it.
   */
  renewSession(): Observable<LoginResponse> {
    const epoch = this.sessionEvents.epoch();
    if (this.renewal && this.renewal.epoch === epoch) return this.renewal.result$;

    const overtaken = () => this.sessionEvents.epoch() !== epoch;
    const renewal = {
      epoch,
      result$: this.authApi.renew().pipe(
        catchError((err: unknown) =>
          statusOf(err) === 403
            ? this.authApi.fetchCsrfToken().pipe(switchMap(() => this.authApi.renew()))
            : throwError(() => err),
        ),
        catchError((err: unknown) =>
          throwError(() => (overtaken() ? new SessionChangedError() : err)),
        ),
        switchMap((me: LoginResponse) =>
          overtaken() ? throwError(() => new SessionChangedError()) : of(me),
        ),
        tap((me: LoginResponse) => {
          this.setPrincipal(me.role, me.username, me.emailVerified);
          this.sessionEvents.renewals++;
        }),
        finalize(() => {
          if (this.renewal === renewal) this.renewal = null;
        }),
        shareReplay(1),
      ),
    };
    this.renewal = renewal;
    return renewal.result$;
  }

  /**
   * The cookies belong to the whole browser, the principal to each tab. A sign-out in another tab
   * deletes the cookies under this one, and a sign-in there replaces them with another account's,
   * while this tab kept showing the previous user's bookings and contact details until its next
   * request. Every sign-in and sign-out is therefore announced on {@link SESSION_CHANNEL}, and a
   * signed-in tab that hears of a different session drops its own: back to the landing page, and
   * after a sign-in it restores the new principal the way a reload would. A guest tab stays as it
   * is (a guest booking in progress is not cut off); its next guarded navigation finds the session
   * (`authGuard` asks again whenever the session hint is present).
   * So the channel is open only while this tab is signed in ({@link setPrincipal} to
   * {@link clear}): an open BroadcastChannel can keep a page out of the back/forward cache, and
   * guest pages, the landing page first, should stay eligible. A page restored from that cache
   * missed the messages sent while it was frozen, so it asks the server instead
   * ({@link checkRestoredPage}).
   */
  private followOtherTabs(): void {
    if (!this.inBrowser) return;
    const win = inject(DOCUMENT).defaultView;
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) this.checkRestoredPage();
    };
    win?.addEventListener('pageshow', onPageShow);
    this.destroyRef.onDestroy(() => {
      this.channel?.close();
      win?.removeEventListener('pageshow', onPageShow);
    });
  }

  /**
   * A signed-in page came back from the back/forward cache, showing what it showed when it was
   * left. Without the session hint the session is over; with it, the cookies may be another
   * user's by now. Being offline says nothing about the session and changes nothing (ADR-023).
   */
  private checkRestoredPage(): void {
    if (!this.isLoggedIn()) return;
    if (!hasRenewableSession()) {
      this.endedElsewhere();
      return;
    }
    const epoch = this.sessionEvents.epoch();
    const role = this.role();
    const username = this.username();
    this.authApi
      .me()
      .pipe(
        catchError((err: unknown) =>
          statusOf(err) === 401 ? this.renewSession() : throwError(() => err),
        ),
      )
      .subscribe({
        next: (me) => {
          if (this.sessionEvents.epoch() !== epoch) return;
          if (me.role === role && me.username === username) return;
          this.replacedElsewhere();
        },
        error: (err: unknown) => {
          if (this.sessionEvents.epoch() === epoch && statusOf(err) === 401) {
            this.sessionEvents.notifyUnauthorized();
          }
        },
      });
  }

  private openChannel(): void {
    // Every browser that runs this bundle (ES2022) has BroadcastChannel; the server has one too.
    if (this.channel || !this.inBrowser) return;
    const channel = (this.channel = new BroadcastChannel(SESSION_CHANNEL));
    channel.onmessage = ({ data }: MessageEvent<SessionMessage>) => {
      if (data?.type === 'signed-out') this.endedElsewhere();
      else if (
        data?.type === 'signed-in' &&
        (data.role !== this.role() || data.username !== this.username())
      ) {
        this.replacedElsewhere();
      }
    };
  }

  /** Drops this tab's session because another tab replaced it; false when there was none. */
  private endedElsewhere(): boolean {
    if (!this.isLoggedIn()) return false;
    this.clear();
    void this.router.navigateByUrl('/');
    return true;
  }

  /** Another user signed in in this browser: drops this tab's session and restores theirs. */
  private replacedElsewhere(): void {
    if (this.endedElsewhere()) this.bootstrap().subscribe({ error: () => undefined });
  }

  /** Records a successful login (or an explicit session restore). */
  applyRole(role: string, username = '', emailVerified = true): void {
    // A newer login supersedes any bootstrap still in flight: its (possibly 401) answer
    // describes the session BEFORE this login and must not be applied.
    this.bootstrapVersion++;
    this.bootstrap$ = null;
    this.setPrincipal(role, username, emailVerified);
    this.bootstrapDone.set(true);
    this.sessionNotice.set(null);
    this.sessionEvents.notifySessionStarted();
    this.channel?.postMessage({ type: 'signed-in', role, username } satisfies SessionMessage);
  }

  /** The code was accepted (POST /api/v1/auth/verify-email): the customer data may load now. */
  markEmailVerified(): void {
    this.emailVerified.set(true);
  }

  private setPrincipal(role: string, username: string, emailVerified: boolean): void {
    this.role.set(role);
    this.username.set(username);
    this.emailVerified.set(emailVerified);
    this.isLoggedIn.set(true);
    this.openChannel();
  }

  clear(): void {
    const hadSession = this.isLoggedIn();
    // A late /me response from a pre-logout bootstrap must not restore auth UI.
    this.bootstrapVersion++;
    this.role.set('');
    this.username.set('');
    this.emailVerified.set(false);
    this.isLoggedIn.set(false);
    this.channel?.close();
    this.channel = null;
    // We now KNOW there is no session, so guarded navigations must not re-ask the server, until
    // the browser holds one again (another tab signed in: authGuard checks the session hint).
    this.bootstrapDone.set(true);
    // Invalidate any in-flight bootstrap so the next bootstrap() starts fresh.
    this.bootstrap$ = null;
    if (hadSession) {
      this.sessionEvents.notifySessionEnded();
    }
  }

  /**
   * Signs out on the server, and only then drops the local session.
   *
   * - A 403 almost always means the boot-time CSRF cookie never arrived (the
   *   fetch is fire-and-forget): refetch it and retry the logout ONCE.
   * - A 401 means the session is already dead server-side — same end state.
   * - Anything else errors out WITHOUT touching local state: the HttpOnly cookie
   *   is still valid, so the UI must keep showing the user as signed in.
   */
  logout(): Observable<void> {
    return this.authApi.logout().pipe(
      catchError((err: unknown) =>
        statusOf(err) === 403
          ? this.authApi.fetchCsrfToken().pipe(switchMap(() => this.authApi.logout()))
          : throwError(() => err),
      ),
      catchError((err: unknown) => (statusOf(err) === 401 ? of(void 0) : throwError(() => err))),
      tap(() => {
        // Announce before clear() closes the channel.
        this.channel?.postMessage({ type: 'signed-out' } satisfies SessionMessage);
        this.clear();
      }),
    );
  }

  /** Promise flavour of {@link logout} for async callers. */
  logoutAndWait(): Promise<void> {
    return firstValueFrom(this.logout(), { defaultValue: undefined });
  }

  /** Where a user of the given role should land after login / bootstrap. */
  dashboardPathFor(role: string): string {
    if (role === 'ROLE_ADMIN') return '/admin';
    if (role === 'ROLE_CUSTOMER') return '/customer';
    return '';
  }

  isBootstrapDone(): boolean {
    return this.bootstrapDone();
  }
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}
