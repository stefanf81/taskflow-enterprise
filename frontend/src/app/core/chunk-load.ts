/**
 * Recovery from a lazy chunk that cannot be loaded.
 *
 * Chunk file names are content hashes, and a deploy replaces the whole set: a tab opened before
 * it still runs the old `main.js`, whose lazy imports now answer 404. A dropped connection fails
 * the same way. Angular never retries a failed `@defer` load or route import, so the only way
 * back is a full page load, which fetches the current `index.html` and its chunks.
 */

/** The messages browsers give a failed dynamic `import()` (Chromium, Firefox, Safari). */
const CHUNK_LOAD_ERROR =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i;

/** sessionStorage key of the last reload this module started. */
export const CHUNK_RELOAD_KEY = 'taskflow_chunk_reload_at';

/** A chunk that still fails this soon after a reload is not stale: stop instead of looping. */
export const CHUNK_RELOAD_GUARD_MS = 30_000;

/** Whether `error` is a dynamic import that could not be loaded. */
export function isChunkLoadError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
  return message !== undefined && CHUNK_LOAD_ERROR.test(message);
}

/**
 * Loads `url` afresh, unless this tab already did so within {@link CHUNK_RELOAD_GUARD_MS}.
 * Returns whether it navigated. Without sessionStorage (blocked, private mode) it does not
 * reload at all: it could not tell a second failure from the first and might loop.
 */
export function reloadForFreshChunks(win: Window, url: string, now = Date.now()): boolean {
  try {
    const last = Number(win.sessionStorage.getItem(CHUNK_RELOAD_KEY));
    if (last > 0 && now - last < CHUNK_RELOAD_GUARD_MS) return false;
    win.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  win.location.assign(url);
  return true;
}
