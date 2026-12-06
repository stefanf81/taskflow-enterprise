import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CHUNK_RELOAD_GUARD_MS,
  CHUNK_RELOAD_KEY,
  isChunkLoadError,
  reloadForFreshChunks,
} from './chunk-load';

describe('isChunkLoadError', () => {
  it.each([
    // Chromium
    'Failed to fetch dynamically imported module: https://shop.example/chunk-AB12.js',
    // Firefox
    'error loading dynamically imported module: https://shop.example/chunk-AB12.js',
    // Safari
    'Importing a module script failed.',
  ])('recognises %s', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
    expect(isChunkLoadError(message)).toBe(true);
  });

  it.each([
    new Error('NG04002: Cannot match any routes'),
    new TypeError('x is undefined'),
    null,
    404,
  ])('ignores %s', (error) => {
    expect(isChunkLoadError(error)).toBe(false);
  });
});

describe('reloadForFreshChunks', () => {
  let storage: Map<string, string>;
  let assign: ReturnType<typeof vi.fn>;
  let win: Window;

  beforeEach(() => {
    storage = new Map();
    assign = vi.fn();
    win = {
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      location: { assign },
    } as unknown as Window;
  });

  it('loads the target URL afresh and remembers when', () => {
    expect(reloadForFreshChunks(win, '/admin', 1_000_000)).toBe(true);
    expect(assign).toHaveBeenCalledWith('/admin');
    expect(storage.get(CHUNK_RELOAD_KEY)).toBe('1000000');
  });

  it('does not reload again while the guard lasts, so a chunk that is really gone cannot loop', () => {
    reloadForFreshChunks(win, '/admin', 1_000_000);
    expect(reloadForFreshChunks(win, '/admin', 1_000_000 + CHUNK_RELOAD_GUARD_MS - 1)).toBe(false);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('reloads again once the guard has passed (the next deploy)', () => {
    reloadForFreshChunks(win, '/admin', 1_000_000);
    expect(reloadForFreshChunks(win, '/barber', 1_000_000 + CHUNK_RELOAD_GUARD_MS)).toBe(true);
    expect(assign).toHaveBeenLastCalledWith('/barber');
  });

  it('does not reload at all without sessionStorage', () => {
    Object.defineProperty(win, 'sessionStorage', {
      get: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    expect(reloadForFreshChunks(win, '/admin')).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });
});
