import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyStylesheet, loadStylesheet } from './lazy-stylesheet';

const links = (href: string) =>
  [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((link) =>
    link.href.endsWith(href),
  );

describe('lazy stylesheets', () => {
  afterEach(() => {
    for (const link of document.head.querySelectorAll('link[rel="stylesheet"]')) {
      link.dispatchEvent(new Event('error'));
    }
  });

  it('downloads a sheet once, without applying it until asked', async () => {
    const first = loadStylesheet('one.css');
    const second = loadStylesheet('one.css');
    expect(links('one.css')).toHaveLength(1);
    const [link] = links('one.css');
    expect(link?.media).toBe('not all');

    link?.dispatchEvent(new Event('load'));
    await Promise.all([first, second]);

    applyStylesheet('one.css', true);
    expect(link?.media).toBe('all');
    applyStylesheet('one.css', false);
    expect(link?.media).toBe('not all');
  });

  it('lets the next visit try again after a failed download', async () => {
    const failed = loadStylesheet('two.css');
    links('two.css')[0]?.dispatchEvent(new Event('error'));
    await failed;
    expect(links('two.css')).toHaveLength(0);

    void loadStylesheet('two.css');
    expect(links('two.css')).toHaveLength(1);
  });

  it('stops holding the page when the download hangs', async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      void loadStylesheet('three.css').then(() => (done = true));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toBe(true);
      // It still applies once it arrives.
      applyStylesheet('three.css', true);
      expect(links('three.css')[0]?.media).toBe('all');
    } finally {
      vi.useRealTimers();
    }
  });
});
