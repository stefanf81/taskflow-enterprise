import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpContext, httpResource } from '@angular/common/http';
import { BarberRating } from '../../types/api';
import { ReviewsApi } from '../api/reviews-api';
import { PUBLIC_REQUEST } from '../http/public-request.token';
import { refreshResource, safeResourceValue } from '../resource-utils';
import { isServerRender } from '../platform';
import { barberRatingResponseListSchema } from '@taskflow/schemas';
import { summarizeShopRatings } from '@taskflow/domain';

@Injectable({ providedIn: 'root' })
export class ReviewStore {
  private readonly reviewsApi = inject(ReviewsApi);

  // Build-time prerendering has no backend. Idle on the server renders the same empty list the
  // browser shows while the request is in flight, so hydration starts from identical markup.
  private readonly prerendering = isServerRender();
  private readonly requested = signal(false);
  private readonly refreshTick = signal(0);
  private readonly ratingsResource = httpResource<BarberRating[]>(
    () => {
      this.refreshTick();
      return this.prerendering || !this.requested()
        ? undefined
        : {
            url: this.reviewsApi.ratingsUrl,
            context: new HttpContext().set(PUBLIC_REQUEST, true),
          };
    },
    {
      defaultValue: [],
      parse: (raw) => barberRatingResponseListSchema.parse(raw),
    },
  );

  /** Error-safe: an empty list (never a throw) while loading or after a failed load. */
  readonly ratings = safeResourceValue<BarberRating[]>(this.ratingsResource, []);
  /**
   * Whether the request has produced a list. False while prerendering (no request is made) and
   * while the first load is in flight, so the prerendered page and the browser's first render
   * agree; once true, an empty list really means "no reviews yet".
   */
  readonly hasLoaded = computed(() => {
    const status = this.ratingsResource.status();
    return status === 'resolved' || status === 'local';
  });
  /** The shop's rating across every barber, or null when nobody has been reviewed. */
  readonly shopSummary = computed(() => summarizeShopRatings(this.ratings()));
  readonly errorMessage = computed(() => {
    const err = this.ratingsResource.error();
    return err ? 'Could not load barber ratings.' : null;
  });
  readonly status = computed<'loading' | 'error' | 'ready'>(() => {
    if (this.ratingsResource.error()) return 'error';
    return this.hasLoaded() ? 'ready' : 'loading';
  });

  /** The stylist step and the shop cards share the same first request. */
  ensureLoaded(): void {
    this.requested.set(true);
  }

  /** After a review, refresh any ratings already requested. A future first read will be fresh. */
  refreshRatings(): void {
    if (this.requested()) refreshResource(this.ratingsResource, this.refreshTick);
  }
}
