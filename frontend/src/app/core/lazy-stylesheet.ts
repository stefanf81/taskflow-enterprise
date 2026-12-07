/**
 * Same-origin stylesheets a lazy section loads for itself (a non-injected `styles` bundle in
 * angular.json), as a `<link>`: `style-src` allows 'self' but no inline styles, and a component's
 * runtime `<style>` would need a hash per release.
 *
 * A sheet is downloaded with `media="not all"`, so it applies nowhere until its section turns it
 * on, and is turned off again when the section closes: a later page must not get its rules.
 */
import { DEFAULT_REQUEST_TIMEOUT_MS } from './http/request-timeout.interceptor';

const sheets = new Map<string, { link: HTMLLinkElement; loaded: Promise<void> }>();

/** Downloads the sheet once, without applying it; resolves when it has loaded or failed. */
export function loadStylesheet(href: string): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve();
  let sheet = sheets.get(href);
  if (!sheet) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.media = 'not all';
    link.href = href;
    const loaded = new Promise<void>((resolve) => {
      // A hung download must not hold the page that waits for it: give up when an API request
      // would (requestTimeoutInterceptor) and let the sheet apply whenever it arrives.
      setTimeout(resolve, DEFAULT_REQUEST_TIMEOUT_MS);
      link.onload = () => resolve();
      // The page still renders, without these rules; the next visit asks again.
      link.onerror = () => {
        sheets.delete(href);
        link.remove();
        resolve();
      };
    });
    document.head.append(link);
    sheets.set(href, (sheet = { link, loaded }));
  }
  return sheet.loaded;
}

/** Applies (or stops applying) a sheet that `loadStylesheet` has started. */
export function applyStylesheet(href: string, applied: boolean): void {
  const link = sheets.get(href)?.link;
  if (link) link.media = applied ? 'all' : 'not all';
}
