// Imported for its side effect, before any hook below: loading the library registers its own
// auto-cleanup afterEach (flush pending work, then unmount every rendered tree). Registered here,
// it runs before this file's afterEach hooks, so a render error raised while a test's tree is
// flushed or unmounted is already recorded when failOnUncaughtRenderErrors checks below. Without
// this import the library registers that hook only when a test file imports it, after this
// file's hooks, and such an error would fail the next test instead.
// The flip side: a test file cannot opt out with `@testing-library/react-native/pure` or
// `dont-cleanup-after-each`, because the hook is registered before it loads. The only switch is
// RNTL_SKIP_AUTO_CLEANUP set before this file runs, which also drops the library's
// act-environment setup for every test.
import '@testing-library/react-native';

import { server } from './mocks/server';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// A render error no error boundary caught is reported by the test renderer through
// console.error ("Uncaught error: …") and otherwise lets the test pass. Fail the test instead:
// a screen that throws on render (a missing provider, say) is a real crash in the app.
const uncaughtRenderErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  const first = args[0];
  if (typeof first === 'string' && first.startsWith('Uncaught error')) {
    const detail = args[1] instanceof Error ? args[1].message : String(args[1] ?? '');
    uncaughtRenderErrors.push(`${first} ${detail}`.trim());
  }
  originalConsoleError(...args);
};
const failOnUncaughtRenderErrors = (when: string) => {
  if (uncaughtRenderErrors.length > 0) {
    const errors = uncaughtRenderErrors.splice(0);
    throw new Error(`Uncaught render error(s) ${when}:\n${errors.join('\n')}`);
  }
};
// Runs after the library's cleanup (see the import at the top of this file). A promise chain
// that an unmount sets off still lands before it: Jest's step from one hook to the next settles
// pending promises (checked with a 20-step chain reporting an error after unmount).
afterEach(() => failOnUncaughtRenderErrors('during the test'));
// A render scheduled by a test's own teardown (a store reset re-running an effect, say) lands
// after afterEach: still fail the file.
afterAll(() => failOnUncaughtRenderErrors('after the last test of this file'));
