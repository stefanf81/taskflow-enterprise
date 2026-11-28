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
afterEach(() => failOnUncaughtRenderErrors('during the test'));
// A render scheduled by a test's own teardown (a store reset re-running an effect, say) lands
// after afterEach: still fail the file.
afterAll(() => failOnUncaughtRenderErrors('after the last test of this file'));
