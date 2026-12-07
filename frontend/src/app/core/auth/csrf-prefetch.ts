import { catchError, of, retry } from 'rxjs';
import { AuthApi } from '../api/auth-api';
import { hasRenewableSession } from './session-hint';

/**
 * Starts fetching the readable CSRF cookie at boot, for a browser that holds a session.
 *
 * Only signed-in users need it: every request a guest can make (booking, cancel, reschedule,
 * review, login, register) is CSRF-exempt on the server, and once signed in, any request that
 * carries the access cookie has the server mint the token (`CookieCsrfTokenRequestHandler`). So a
 * guest page load does not spend a request on it. A browser with a session may send a protected
 * write before any such response (its cookie is a session cookie, gone after a browser restart),
 * so it is fetched early, but not awaited: blocking bootstrap on it held first render for up to
 * the timeout on slow networks. Each try is bounded by the app-wide request timeout
 * (`requestTimeoutInterceptor`); failures are retried twice with a short pause, and logout and
 * session renewal also refetch the token themselves when the server answers 403.
 */
export function prefetchCsrfToken(authApi: AuthApi): void {
  if (!hasRenewableSession()) return;
  authApi
    .fetchCsrfToken()
    .pipe(
      retry({ count: 2, delay: 1500 }),
      catchError(() => of(void 0)),
    )
    .subscribe();
}
