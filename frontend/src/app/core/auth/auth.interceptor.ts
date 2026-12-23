import { HttpInterceptorFn, HttpXsrfTokenExtractor } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { catchError, switchMap, throwError } from 'rxjs';
import { PUBLIC_REQUEST } from '../http/public-request.token';
import { SessionEvents } from '../session-events';
import { AuthState, SessionChangedError } from './auth.state';
import { hasRenewableSession } from './session-hint';

/** Name of the CSRF header (`withXsrfConfiguration` in app.config.ts). */
const XSRF_HEADER = 'X-XSRF-TOKEN';

// The JWT is stored in an HttpOnly, SameSite=Strict cookie set by the backend.
// The browser automatically attaches it to same-origin /api requests, so the
// interceptor never reads or writes the token in JavaScript (XSS-safe).
//
// Endpoints that are callable without a session mark their requests with the
// PUBLIC_REQUEST context token at the API layer (see core/api/*). A 401 from a
// protected request first tries to renew the session with the HttpOnly refresh
// cookie (only when the readable session hint says one exists) and replays the
// request once: the replay goes to `next`, past this interceptor, so its own 401 cannot renew
// again. Nothing is marked on the request for that: `httpResource.reload()` sends the same request
// object again, and a mark would outlive the replay and end the session at the next expiry. Spring rejects the token before any handler runs, so the replay
// cannot repeat a side effect. When renewal is impossible or the server rejects
// the refresh credential, the 401 is broadcast through SessionEvents so app state
// can react (AuthState clears the in-memory role) without a global DOM event bus.
// A renewal that fails for another reason (offline, timeout, 5xx) keeps the session:
// the caller gets that error, and the next request tries again.
//
// Every request remembers the session it was sent under (SessionEvents.epoch). Once a
// sign-in or sign-out has replaced that session, its 401 is about a session that no
// longer exists here: it neither ends the current one nor renews and replays.
//
// Angular's XSRF interceptor runs before this one, so a replayed write still carries the CSRF token
// it was first sent with. The server may have set a new one since (with the renewal, or with
// another request's answer) and would refuse the old one with a 403: the replay reads it again.
//
// It also remembers how many renewals had happened (SessionEvents.renewals). Concurrent 401s
// share one renewal while it is in flight, but one that answers just after it finished
// would start another, rotating the refresh cookie again and spending a request of the
// server's strict per-address auth budget. A request sent before a renewal that has since
// succeeded only carried the old cookie: it is replayed at once.
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const sessionEvents = inject(SessionEvents);
  const injector = inject(Injector);
  const xsrfToken = inject(HttpXsrfTokenExtractor);
  const sentUnder = sessionEvents.epoch();
  const sessionUnchanged = () => sessionEvents.epoch() === sentUnder;
  const renewalsBefore = sessionEvents.renewals;

  return next(req).pipe(
    catchError((err) => {
      if (err.status !== 401 || req.context.get(PUBLIC_REQUEST) || !sessionUnchanged()) {
        return throwError(() => err);
      }
      if (!hasRenewableSession()) {
        sessionEvents.notifyUnauthorized();
        return throwError(() => err);
      }
      const withCurrentXsrfToken = () => {
        const token = req.headers.has(XSRF_HEADER) ? xsrfToken.getToken() : null;
        return token ? req.clone({ setHeaders: { [XSRF_HEADER]: token } }) : req;
      };
      const replay = () =>
        next(withCurrentXsrfToken()).pipe(
          catchError((replayErr) => {
            if (replayErr?.status === 401 && sessionUnchanged()) {
              sessionEvents.notifyUnauthorized();
            }
            return throwError(() => replayErr);
          }),
        );
      // Renewed since this request left: the browser already has the fresh cookie.
      if (sessionEvents.renewals !== renewalsBefore) return replay();
      return injector
        .get(AuthState)
        .renewSession()
        .pipe(
          catchError((renewalErr: unknown) => {
            if (renewalErr instanceof SessionChangedError) return throwError(() => err);
            if ((renewalErr as { status?: number } | null)?.status === 401) {
              sessionEvents.notifyUnauthorized();
              return throwError(() => err);
            }
            return throwError(() => renewalErr);
          }),
          switchMap(replay),
        );
    }),
  );
};
