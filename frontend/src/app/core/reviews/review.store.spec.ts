import { TestBed, ComponentFixture } from '@angular/core/testing';
import { Component, inject } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ReviewStore } from './review.store';
import { BarberRating } from '../../types/api';

@Component({ template: '' })
class TestHost {
  readonly store = inject(ReviewStore);
}

describe('ReviewStore', () => {
  let store: ReviewStore;
  let httpMock: HttpTestingController;
  let fixture: ComponentFixture<TestHost>;

  const mockRatings: BarberRating[] = [
    { barberName: 'Alex the Barber', averageRating: 4.8, reviewCount: 12 },
    { barberName: 'Sara the Stylist', averageRating: 4.9, reviewCount: 15 },
  ];

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [provideHttpClient(), provideHttpClientTesting(), ReviewStore],
    });

    fixture = TestBed.createComponent(TestHost);
    store = fixture.componentInstance.store;
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();

    await fixture.whenStable();
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('stays idle until a reader asks for ratings', () => {
    store.refreshRatings();
    fixture.detectChanges();
    httpMock.expectNone('/api/v1/reviews/public/barber-ratings');
    expect(store.ratings()).toEqual([]);
    expect(store.errorMessage()).toBeNull();
  });

  it('shares one load between consumers', async () => {
    store.ensureLoaded();
    store.ensureLoaded();
    fixture.detectChanges();

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/reviews/public/barber-ratings'));
    expect(req.request.method).toBe('GET');
    req.flush(mockRatings);

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.ratings().length).toBe(2);
    expect(store.ratings()[0]!.barberName).toBe('Alex the Barber');
    expect(store.ratings()[0]!.averageRating).toBe(4.8);
    store.ensureLoaded();
    fixture.detectChanges();
    httpMock.expectNone('/api/v1/reviews/public/barber-ratings');
  });

  it('should surface error on HTTP failure', async () => {
    store.ensureLoaded();
    fixture.detectChanges();

    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/reviews/public/barber-ratings'));
    req.error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });

    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.errorMessage()).toBe('Could not load barber ratings.');
    // Reading the raw resource value would throw here (FE-1): the safe view yields [].
    expect(() => store.ratings()).not.toThrow();
    expect(store.ratings()).toEqual([]);
  });

  it('refreshes previously requested ratings after a review', async () => {
    // First load
    store.ensureLoaded();
    fixture.detectChanges();
    httpMock
      .expectOne((r) => r.url.includes('/api/v1/reviews/public/barber-ratings'))
      .flush(mockRatings);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.ratings().length).toBe(2);

    // Second load
    store.refreshRatings();
    fixture.detectChanges();
    const req = httpMock.expectOne((r) => r.url.includes('/api/v1/reviews/public/barber-ratings'));
    req.flush([mockRatings[0]]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.ratings().length).toBe(1);
  });

  it('reports hasLoaded and a shop summary once the ratings have answered', async () => {
    expect(store.hasLoaded()).toBe(false);
    store.ensureLoaded();
    fixture.detectChanges();
    httpMock.expectOne('/api/v1/reviews/public/barber-ratings').flush([]);
    await fixture.whenStable();
    expect(store.hasLoaded()).toBe(true);
    expect(store.shopSummary()).toBeNull();

    store.refreshRatings();
    fixture.detectChanges();
    httpMock
      .expectOne((r) => r.url.includes('/api/v1/reviews/public/barber-ratings'))
      .flush(mockRatings);
    await fixture.whenStable();

    expect(store.shopSummary()).toEqual({
      averageRating: (4.8 * 12 + 4.9 * 15) / 27,
      reviewCount: 27,
      topBarber: mockRatings[1],
    });
  });
});
