import { TestBed } from '@angular/core/testing';
import { Type, signal } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree,
  provideRouter,
} from '@angular/router';
import { Observable, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FlashMessages } from '../ui/flash-messages';
import { SESSION_CHECK_FAILED_MESSAGE, authGuard } from './auth.guard';
import { AuthState, NoSessionError } from './auth.state';

/** Node's process, which reports unhandled promise rejections (the specs run in Node). */
declare const process: unknown;
const nodeProcess = process as {
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
  off(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
};

/** Normalizes a guard result (boolean or UrlTree) into a comparable string. */
function asPath(result: unknown): string {
  return result instanceof UrlTree ? result.toString() : String(result);
}

describe('authGuard', () => {
  let auth: {
    role: ReturnType<typeof signal<string>>;
    isBootstrapDone: ReturnType<typeof vi.fn>;
    bootstrap: ReturnType<typeof vi.fn>;
  };

  const runGuard = (url = '/admin') =>
    TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot),
    );

  beforeEach(() => {
    auth = {
      role: signal(''),
      isBootstrapDone: vi.fn(() => false),
      bootstrap: vi.fn(() => of('')),
    };
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthState, useValue: auth }],
    });
  });

  it('lets an authenticated admin through to /admin', () => {
    auth.role.set('ROLE_ADMIN');
    expect(runGuard('/admin')).toBe(true);
  });

  it('lets an authenticated customer through to /customer', () => {
    auth.role.set('ROLE_CUSTOMER');
    expect(runGuard('/customer')).toBe(true);
  });

  it('redirects an admin deep-linking to /customer back to /admin', () => {
    auth.role.set('ROLE_ADMIN');
    expect(asPath(runGuard('/customer'))).toBe('/admin');
  });

  it('redirects a customer deep-linking to /admin back to /customer', () => {
    auth.role.set('ROLE_CUSTOMER');
    expect(asPath(runGuard('/admin'))).toBe('/customer');
  });

  it('sends guests to the landing page once bootstrap has already finished', () => {
    auth.isBootstrapDone.mockReturnValue(true);
    expect(asPath(runGuard())).toBe('/');
    expect(auth.bootstrap).not.toHaveBeenCalled();
  });

  it('lets a restored admin through to the exact /admin URL it asked for', async () => {
    auth.bootstrap.mockReturnValue(of('ROLE_ADMIN'));
    const result = await firstValueFrom(runGuard() as Observable<unknown>);
    expect(result).toBe(true);
  });

  it('keeps nested customer URLs (query + fragment) when the restored role matches', async () => {
    auth.bootstrap.mockReturnValue(of('ROLE_CUSTOMER'));
    const result = await firstValueFrom(
      runGuard('/customer/book?service=Fade#step-3') as Observable<unknown>,
    );
    expect(result).toBe(true);
  });

  it('lets a signed-in customer reach /customer/book without redirecting', () => {
    auth.role.set('ROLE_CUSTOMER');
    expect(runGuard('/customer/book')).toBe(true);
  });

  it('keeps an admin out of the customer booking route', () => {
    auth.role.set('ROLE_ADMIN');
    expect(asPath(runGuard('/customer/book'))).toBe('/admin');
  });

  it('redirects a restored customer who deep-linked to /admin to /customer', async () => {
    auth.bootstrap.mockReturnValue(of('ROLE_CUSTOMER'));
    const result = await firstValueFrom(runGuard('/admin?tab=x') as Observable<unknown>);
    expect(asPath(result)).toBe('/customer');
  });

  it('redirects a restored admin who deep-linked to /customer to /admin', async () => {
    auth.bootstrap.mockReturnValue(of('ROLE_ADMIN'));
    const result = await firstValueFrom(runGuard('/customer') as Observable<unknown>);
    expect(asPath(result)).toBe('/admin');
  });

  it('sends guests to the landing page when bootstrap resolves without a role', async () => {
    auth.bootstrap.mockReturnValue(of(''));
    const result = await firstValueFrom(runGuard() as Observable<unknown>);
    expect(asPath(result)).toBe('/');
  });

  it.each([
    ['the server rejected the session', { status: 401 }],
    ['the browser holds no session', new NoSessionError()],
  ])('sends a guest to the landing page quietly when %s', async (_case, error) => {
    auth.bootstrap.mockReturnValue(throwError(() => error));
    const result = await firstValueFrom(runGuard() as Observable<unknown>);
    expect(asPath(result)).toBe('/');
    expect(TestBed.inject(FlashMessages).errorMessage()).toBeNull();
  });

  it.each([
    ['the server is down', { status: 503 }],
    ['the network failed', { status: 0 }],
  ])('says the session could not be checked when %s', async (_case, error) => {
    auth.bootstrap.mockReturnValue(throwError(() => error));
    const result = await firstValueFrom(runGuard() as Observable<unknown>);
    expect(asPath(result)).toBe('/');
    expect(TestBed.inject(FlashMessages).errorMessage()).toBe(SESSION_CHECK_FAILED_MESSAGE);
  });

  describe('while the session is being restored', () => {
    const setHint = () => (document.cookie = 'taskflow_session=1; path=/');
    const dropHint = () => (document.cookie = 'taskflow_session=; max-age=0; path=/');
    let loadPage: ReturnType<typeof vi.fn<() => Promise<Type<unknown>>>>;
    let loadSection: ReturnType<typeof vi.fn<() => Promise<Type<unknown>>>>;

    /** The router state of `/admin/appointments`: the dashboard page and its lazy section. */
    const enter = () =>
      TestBed.runInInjectionContext(() =>
        authGuard(
          {} as ActivatedRouteSnapshot,
          {
            url: '/admin/appointments',
            root: {
              routeConfig: null,
              children: [
                {
                  routeConfig: { path: 'admin', loadComponent: loadPage },
                  children: [
                    {
                      routeConfig: { path: 'appointments', loadComponent: loadSection },
                      children: [],
                    },
                  ],
                },
              ],
            },
          } as unknown as RouterStateSnapshot,
        ),
      );

    beforeEach(() => {
      loadPage = vi.fn(() => Promise.resolve(class {}));
      loadSection = vi.fn(() => Promise.resolve(class {}));
      auth.bootstrap.mockReturnValue(new Subject<string>());
    });

    afterEach(() => dropHint());

    it('starts downloading the page and its section before /auth/me has answered', () => {
      setHint();
      void enter();
      expect(auth.bootstrap).toHaveBeenCalled();
      expect(loadPage).toHaveBeenCalledTimes(1);
      expect(loadSection).toHaveBeenCalledTimes(1);
    });

    it('reaches the lazy section with the real router, before the session check answers', async () => {
      setHint();
      const pending = new Subject<string>();
      auth.bootstrap.mockReturnValue(pending);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          { provide: AuthState, useValue: auth },
          provideRouter([
            {
              path: 'admin',
              canActivate: [authGuard],
              loadComponent: loadPage,
              loadChildren: () =>
                Promise.resolve([{ path: 'appointments', loadComponent: loadSection }]),
            },
          ]),
        ],
      });
      // Left pending: the navigation is torn down with the test.
      void TestBed.inject(Router)
        .navigateByUrl('/admin/appointments')
        .catch(() => undefined);
      await vi.waitFor(() => expect(loadSection).toHaveBeenCalled());

      expect(loadPage).toHaveBeenCalled();
    });

    it('asks again in a tab that settled as signed out once another tab has signed in', async () => {
      // This tab was signed out (or never signed in): the bootstrap is done, with no role.
      auth.isBootstrapDone.mockReturnValue(true);
      auth.bootstrap.mockReturnValue(of('ROLE_ADMIN'));
      // Another tab signed in: the browser holds a session again.
      setHint();

      const result = enter();
      expect(result).toBeInstanceOf(Observable);
      expect(await firstValueFrom(result as Observable<unknown>)).toBe(true);
      expect(auth.bootstrap).toHaveBeenCalled();
    });

    it('downloads nothing for a browser without a session', () => {
      void enter();
      expect(loadPage).not.toHaveBeenCalled();
    });

    it('downloads nothing extra once the role is known (nothing waits)', () => {
      setHint();
      auth.role.set('ROLE_ADMIN');
      expect(enter()).toBe(true);
      expect(loadPage).not.toHaveBeenCalled();
    });

    it('leaves a failed download to the router', async () => {
      setHint();
      // Plain functions: a vi.fn() attaches its own handler to a promise it returns, which would
      // hide an unhandled rejection.
      loadPage = (() =>
        Promise.reject(new Error('Failed to fetch dynamically imported module'))) as never;
      loadSection = (() => {
        throw new Error('broken loader');
      }) as never;
      const unhandled = vi.fn();
      nodeProcess.on('unhandledRejection', unhandled);
      try {
        expect(enter()).toBeInstanceOf(Observable);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        nodeProcess.off('unhandledRejection', unhandled);
      }
    });
  });
});
