import { ResourceStatus, signal } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { keepValueWhileLoading, refreshResource, safeResourceValue } from './resource-utils';

/** A resource whose value() throws while it has none, like Angular 22's ResourceValueError. */
function fakeResource<T>() {
  const value = signal<T | undefined>(undefined);
  return {
    value: value,
    resource: {
      hasValue: () => value() !== undefined,
      value: (): T => {
        const current = value();
        if (current === undefined) throw new Error('ResourceValueError');
        return current;
      },
    },
  };
}

describe('safeResourceValue', () => {
  it('returns the fallback instead of throwing while the resource has no value', () => {
    const { resource } = fakeResource<string[]>();
    const safe = safeResourceValue(resource, []);

    expect(() => resource.value()).toThrow();
    expect(safe()).toEqual([]);
  });

  it('follows the resource once a value arrives and falls back again when it is lost', () => {
    const { value, resource } = fakeResource<string[]>();
    const safe = safeResourceValue(resource, ['fallback']);

    value.set(['a', 'b']);
    expect(safe()).toEqual(['a', 'b']);

    value.set(undefined);
    expect(safe()).toEqual(['fallback']);
  });
});

describe('keepValueWhileLoading', () => {
  /** Mimics httpResource with a defaultValue: `hasValue()` holds even while a request loads. */
  function fakeLoadingResource<T>(defaultValue: T) {
    const status = signal<ResourceStatus>('idle');
    const value = signal<T>(defaultValue);
    return {
      status,
      value,
      resource: {
        status,
        hasValue: () => status() !== 'error',
        value: (): T => {
          if (status() === 'error') throw new Error('ResourceValueError');
          return value();
        },
      },
    };
  }

  /** The resource switching to a new request: its default until the answer arrives. */
  function load<T>(fake: ReturnType<typeof fakeLoadingResource<T>>, defaultValue: T): void {
    fake.status.set('loading');
    fake.value.set(defaultValue);
  }

  function resolve<T>(fake: ReturnType<typeof fakeLoadingResource<T>>, value: T): void {
    fake.value.set(value);
    fake.status.set('resolved');
  }

  it('gives the fallback on the first load, when there is nothing to keep', () => {
    const fake = fakeLoadingResource<string[]>([]);
    const kept = keepValueWhileLoading(fake.resource, ['fallback'], () => 1);

    load(fake, []);
    expect(kept()).toEqual(['fallback']);
  });

  it('keeps the last answer while the next request loads, then shows the new one', () => {
    const fake = fakeLoadingResource<string[]>([]);
    const kept = keepValueWhileLoading(fake.resource, [], () => 1);
    resolve(fake, ['page 1']);
    expect(kept()).toEqual(['page 1']);

    load(fake, []);
    expect(kept()).toEqual(['page 1']);

    resolve(fake, ['page 2']);
    expect(kept()).toEqual(['page 2']);
  });

  it('gives the fallback on an error, so a failed load never passes for data', () => {
    const fake = fakeLoadingResource<string[]>([]);
    const kept = keepValueWhileLoading(fake.resource, ['fallback'], () => 1);
    resolve(fake, ['page 1']);

    fake.status.set('error');
    expect(kept()).toEqual(['fallback']);
    load(fake, []);
    expect(kept()).toEqual(['fallback']);
  });

  it('drops the value once the resource is idle (signed out), so the next user starts empty', () => {
    const fake = fakeLoadingResource<string[]>([]);
    const kept = keepValueWhileLoading(fake.resource, [], () => 1);
    resolve(fake, ["Alice's bookings"]);

    fake.status.set('idle');
    fake.value.set([]);
    expect(kept()).toEqual([]);
    load(fake, []);
    expect(kept()).toEqual([]);
  });

  it('drops the value of an earlier session even if nothing read it in between', () => {
    let epoch = 1;
    const fake = fakeLoadingResource<string[]>([]);
    const kept = keepValueWhileLoading(fake.resource, [], () => epoch);
    resolve(fake, ["Alice's bookings"]);
    expect(kept()).toEqual(["Alice's bookings"]);

    fake.status.set('idle');
    epoch = 3; // signed out, then someone else signed in
    load(fake, []);
    expect(kept()).toEqual([]);
  });
});

describe('refreshResource', () => {
  it('does not bump the tick when reload() accepted the refresh', () => {
    const tick = signal(0);
    refreshResource({ reload: () => true }, tick);
    expect(tick()).toBe(0);
  });

  it('bumps the tick when reload() declined because a load is in flight', () => {
    const tick = signal(3);
    refreshResource({ reload: () => false }, tick);
    refreshResource({ reload: () => false }, tick);
    expect(tick()).toBe(5);
  });
});
