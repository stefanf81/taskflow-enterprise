import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivateFn, Router, UrlTree } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { FlashMessages } from '../ui/flash-messages';
import { AuthState, isNoSessionError } from './auth.state';
import { hasRenewableSession } from './session-hint';

/** Banner after a guarded page could not check the session (offline, server down). */
export const SESSION_CHECK_FAILED_MESSAGE =
  'Could not reach the server to restore your session. Please try again in a moment.';

/**
 * C2 — client-side route guard.
 *
 * Protects the admin and customer dashboards from being opened while logged out.
 * The guard reads the in-memory `AuthState` role (never `sessionStorage`). If the
 * role hasn't been restored yet (e.g. a hard refresh or a direct deep-link), it
 * triggers `AuthState.bootstrap()` which re-derives the role from the server's
 * HttpOnly session cookie via `me()`.
 *
 * Both paths share one decision: a role that matches the requested section gets
 * the requested URL exactly as asked (query string and fragment included); only
 * a mismatch is redirected to the role's own dashboard.
 *
 * Note: this is a UX guard only. Every protected data endpoint is independently
 * gated on the server by `SecurityConfig` role checks, so a bypassed guard cannot
 * reach any real data.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthState);
  const router = inject(Router);

  /** `true` when `role` may see `state.url`, otherwise where it should go instead. */
  const decide = (role: string): boolean | UrlTree => {
    if (role !== 'ROLE_ADMIN' && role !== 'ROLE_CUSTOMER') {
      return router.createUrlTree(['']);
    }
    const section = router.parseUrl(state.url).root.children['primary']?.segments[0]?.path;
    // Enforce role→section: an admin deep-linking to /customer is sent to /admin.
    if (role === 'ROLE_ADMIN' && section === 'customer') {
      return router.createUrlTree(['/admin']);
    }
    if (role === 'ROLE_CUSTOMER' && section === 'admin') {
      return router.createUrlTree(['/customer']);
    }
    return true;
  };

  const role = auth.role();
  if (role) {
    return decide(role);
  }

  // No role in memory yet — try to restore from the server. A failure other than "no session"
  // leaves the bootstrap open, so the next guarded navigation (Back, a reload) asks again. A tab
  // that has settled as signed out asks again too once the browser holds a session (the hint
  // cookie): another tab signed in since, and this tab never hears of it.
  const renewable = hasRenewableSession();
  if (!auth.isBootstrapDone() || renewable) {
    // The router downloads a lazy page only once its guards have passed, and this one waits for
    // /auth/me: on a reload or deep link the dashboard's chunks would start one round trip late.
    if (renewable) prefetchComponents(state.root);
    const flash = inject(FlashMessages);
    return auth.bootstrap().pipe(
      map((resolvedRole) => decide(resolvedRole)),
      catchError((err: unknown) => {
        if (!isNoSessionError(err)) flash.errorMessage.set(SESSION_CHECK_FAILED_MESSAGE);
        return of(router.createUrlTree(['']));
      }),
    );
  }

  return router.createUrlTree(['']);
};

/**
 * Starts downloading the lazy components of the route being entered (the page and its section).
 * They are public code, and the router's own load afterwards gets the module the browser already
 * has. A failure is left to that load, which reports it.
 */
function prefetchComponents(snapshot: ActivatedRouteSnapshot): void {
  try {
    const loading = snapshot.routeConfig?.loadComponent?.();
    if (loading instanceof Promise) loading.catch(() => undefined);
  } catch {
    // Reported by the router's own load.
  }
  snapshot.children.forEach(prefetchComponents);
}
