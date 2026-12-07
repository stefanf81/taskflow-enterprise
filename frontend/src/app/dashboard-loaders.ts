import { Injectable } from '@angular/core';
import { loadStylesheet } from './core/lazy-stylesheet';

/**
 * The admin section's Tailwind utilities (`features/admin/admin-utilities.css`, the
 * `admin-utilities` styles bundle in angular.json). They are not in `styles.css`, which every
 * guest page loads; the admin page waits for them, and AdminDashboard applies them while it is
 * open.
 */
export const ADMIN_STYLESHEET = 'admin-utilities.css';

/*
 * The dashboard chunks, shared by the lazy routes (app.routes.ts) and the login-modal prefetch.
 * Both go through the same dynamic import, so the prefetched chunk is the one the router loads
 * (same file, same import-map SRI hash, evaluated once).
 */
export const loadAdminDashboard = () =>
  Promise.all([import('./features/admin/admin-dashboard'), loadStylesheet(ADMIN_STYLESHEET)]).then(
    ([m]) => m.AdminDashboard,
  );

export const loadCustomerPortal = () =>
  import('./features/customer/customer-portal').then((m) => m.CustomerPortal);

/**
 * Downloads both dashboard chunks once the login modal opens. A successful login navigates
 * straight to a dashboard, which otherwise waited one more round trip for its chunk after the
 * login response. The role is unknown until then, so both are fetched (~15 kB transfer); guests
 * who never open the modal download neither.
 */
@Injectable({ providedIn: 'root' })
export class DashboardPrefetch {
  private started = false;

  prefetch(): void {
    if (this.started) return;
    this.started = true;
    // A failed prefetch is not an error: the route load requests the chunk again.
    void Promise.allSettled([loadAdminDashboard(), loadCustomerPortal()]);
  }
}
