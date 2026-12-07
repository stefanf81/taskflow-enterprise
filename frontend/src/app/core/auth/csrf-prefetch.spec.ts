import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthApi } from '../api/auth-api';
import { prefetchCsrfToken } from './csrf-prefetch';
import { SESSION_HINT_COOKIE } from './session-hint';

describe('prefetchCsrfToken', () => {
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    document.cookie = `${SESSION_HINT_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    httpMock.verify();
  });

  it('sends nothing for a guest: none of their requests needs the token', () => {
    prefetchCsrfToken(TestBed.inject(AuthApi));

    httpMock.expectNone((r) => r.url.includes('/api/v1/auth/csrf'));
  });

  it('fetches the token for a browser that holds a session', () => {
    document.cookie = `${SESSION_HINT_COOKIE}=1; path=/`;

    prefetchCsrfToken(TestBed.inject(AuthApi));

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/auth/csrf'));
    expect(req.request.method).toBe('GET');
    req.flush(null);
  });
});
