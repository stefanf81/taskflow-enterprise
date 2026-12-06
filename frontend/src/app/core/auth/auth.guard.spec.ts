import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  RouterStateSnapshot,
  UrlTree,
  provideRouter,
} from '@angular/router';
import { Observable, firstValueFrom, of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FlashMessages } from '../ui/flash-messages';
import { SESSION_CHECK_FAILED_MESSAGE, authGuard } from './auth.guard';
import { AuthState, NoSessionError } from './auth.state';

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
});
