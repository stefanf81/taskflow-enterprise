import { ResourceStatus, Signal, WritableSignal, computed, linkedSignal } from '@angular/core';

/** The slice of Angular's `Resource` the helpers below need. */
interface ReadableResource<T> {
  hasValue(): boolean;
  value(): T;
}

/**
 * Error-safe view of a resource's value.
 *
 * In Angular 22, reading `resource.value()` THROWS (`ResourceValueError`) while
 * the resource is in the error state — `defaultValue` does not prevent it. A raw
 * `.value` exposed from a store therefore turns one failed request into an
 * exception in every template/computed that reads it, which blanks the whole
 * view. This returns `fallback` instead whenever there is no usable value; pair
 * it with the store's own `errorMessage` to render the failure.
 */
export function safeResourceValue<T>(resource: ReadableResource<T>, fallback: T): Signal<T> {
  return computed(() => (resource.hasValue() ? resource.value() : fallback));
}

/**
 * Whether a list resource has produced a list: once true, an empty list really means "none".
 *
 * It stays true while a `reload()` runs, because the resource keeps its value then; without that
 * the list gave way to its loading state after every save. A retry after a failed load is a reload
 * too, but has no list yet, so what counts is whether there was one before it.
 */
export function hasLoadedOnce(resource: { status(): ResourceStatus }): Signal<boolean> {
  return linkedSignal<ResourceStatus, boolean>({
    source: () => resource.status(),
    computation: (status, previous) =>
      status === 'resolved' ||
      status === 'local' ||
      (status === 'reloading' && previous?.value === true),
  }).asReadonly();
}

/** Marks the `loading` state in {@link keepValueWhileLoading}'s source. */
const LOADING = Symbol('loading');

/**
 * Like {@link safeResourceValue}, but while a changed request loads (a page turn, a filter, a
 * search, a refresh that restarted the load) it keeps the value the previous request resolved
 * to. A resource whose request changed reports its `defaultValue` with `hasValue()` true, so a
 * list built on `safeResourceValue` blanked its rows, counters and pagination on every change,
 * and the button that had focus left the DOM.
 *
 * Only `loading` keeps the old value: on an error or once the resource is idle this gives
 * `fallback`, so a failed load never passes for data.
 *
 * `epoch` is `SessionEvents.epoch`: a value is kept only within the session it was loaded in. The
 * idle state in between is not enough, because this signal is lazy: if nothing reads it while the
 * user is signed out, the next user's first load would still find the previous user's value.
 */
export function keepValueWhileLoading<T>(
  resource: ReadableResource<T> & { status(): ResourceStatus },
  fallback: T,
  epoch: () => number,
): Signal<T> {
  return linkedSignal<{ next: T | typeof LOADING; epoch: number }, T>({
    source: () => ({
      next:
        resource.status() === 'loading'
          ? LOADING
          : resource.hasValue()
            ? resource.value()
            : fallback,
      epoch: epoch(),
    }),
    computation: ({ next, epoch: current }, previous) => {
      if (next !== LOADING) return next;
      return previous && previous.source.epoch === current ? previous.value : fallback;
    },
  }).asReadonly();
}

/**
 * Forces a refetch that is never silently dropped.
 *
 * `resource.reload()` is a no-op (returns false) while a load is already in
 * flight, so a change that lands mid-load (a second SSE event, a retry click)
 * would be lost. When `reload()` declines, bump `tick` instead: the store reads
 * `tick` inside its request function, so the changed request restarts the load.
 */
export function refreshResource(
  resource: { reload(): boolean },
  tick: WritableSignal<number>,
): void {
  if (!resource.reload()) {
    tick.update((n) => n + 1);
  }
}
