/**
 * Vitest test setup — mocks browser APIs not available in jsdom.
 *
 * Angular's @defer (on viewport) uses IntersectionObserver, which is not
 * implemented by jsdom. This mock prevents test warnings/failures when
 * deferred components are rendered in unit tests.
 */

// --- IntersectionObserver mock ---
class MockIntersectionObserver implements IntersectionObserver {
  readonly root: Element | Document | null = null;
  readonly rootMargin: string = '';
  readonly scrollMargin: string = '';
  readonly thresholds: ReadonlyArray<number> = [];

  constructor(
    private callback: IntersectionObserverCallback,
    _options?: IntersectionObserverInit,
  ) {}

  observe(_target: Element): void {
    // Immediately trigger callback as intersecting so deferred content renders
    // in test environments.
    this.callback(
      [{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry],
      this,
    );
  }

  unobserve(_target: Element): void {}

  disconnect(): void {}

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

Object.defineProperty(window, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: MockIntersectionObserver,
});

Object.defineProperty(globalThis, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: MockIntersectionObserver,
});

// --- ResizeObserver mock (safety — some Angular internals may use it) ---
class MockResizeObserver implements ResizeObserver {
  constructor(_callback: ResizeObserverCallback) {}

  observe(_target: Element): void {}
  unobserve(_target: Element): void {}
  disconnect(): void {}
}

Object.defineProperty(window, 'ResizeObserver', {
  writable: true,
  configurable: true,
  value: MockResizeObserver,
});

Object.defineProperty(globalThis, 'ResizeObserver', {
  writable: true,
  configurable: true,
  value: MockResizeObserver,
});

// --- BroadcastChannel (in-process) ---
// Node's own BroadcastChannel reaches every worker thread of the process, so test files running in
// parallel could sign each other's AuthState out (core/auth/auth.state.ts). This one only reaches
// channels of the same name in this test file, and delivers asynchronously like the real one.
const openChannels = new Set<InProcessBroadcastChannel>();

class InProcessBroadcastChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) {
    openChannels.add(this);
  }

  postMessage(data: unknown): void {
    for (const other of openChannels) {
      if (other === this || other.name !== this.name) continue;
      queueMicrotask(() => {
        if (openChannels.has(other)) other.onmessage?.(new MessageEvent('message', { data }));
      });
    }
  }

  close(): void {
    openChannels.delete(this);
  }
}

Object.defineProperty(globalThis, 'BroadcastChannel', {
  writable: true,
  configurable: true,
  value: InProcessBroadcastChannel,
});
