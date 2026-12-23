import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthState } from '../../../core/auth/auth.state';
import { DEFAULT_SHOP_RULES } from '@taskflow/domain';
import { RetiredServicesStore } from './retired-services.store';
import { AdminServicesTab } from './admin-services-tab';

describe('AdminServicesTab', () => {
  let fixture: ComponentFixture<AdminServicesTab>;
  let httpMock: HttpTestingController;

  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';

  function flush(url: string, body: object, status = 200): void {
    const req = httpMock.expectOne(url);
    if (status === 200) {
      req.flush(body);
    } else {
      req.flush(body, { status, statusText: 'Error' });
    }
  }

  /**
   * Answers the requests the tab makes on mount (menu, retired services, retail products, and the
   * shop info the announcement editor starts from).
   * All are flushed before waiting: whenStable() does not settle while one is pending.
   */
  async function respond(
    body: object,
    status = 200,
    retired: { body: object; status?: number } = { body: [] },
  ): Promise<void> {
    flush('/api/v1/catalog', body, status);
    flush('/api/v1/catalog/retired', retired.body, retired.status);
    flush('/api/v1/catalog/products', []);
    httpMock
      .match((r) => r.url.endsWith('/public/shop'))
      .forEach((r) => r.flush({ ...DEFAULT_SHOP_RULES, timeZone: 'UTC' }));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AdminServicesTab],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'admin');
    fixture = TestBed.createComponent(AdminServicesTab);
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  afterEach(() => httpMock.verify());

  const retiredService = {
    id: 7,
    name: 'Old Fade',
    price: 30,
    durationMinutes: 25,
    category: 'hair',
  };

  it('shows a loading state until the catalog arrives', async () => {
    expect(text()).toContain('Loading catalog');
    await respond([]);
    expect(text()).not.toContain('Loading catalog');
  });

  it('lists every service with its price and duration', async () => {
    await respond([
      { id: 1, name: 'Classic Haircut', price: 25, durationMinutes: 30, category: 'hair' },
      {
        id: 2,
        name: 'Beard Trim',
        price: 15,
        durationMinutes: 20,
        category: 'beard',
        description: 'Shape and line-up',
      },
    ]);

    expect(text()).toContain('Classic Haircut');
    expect(text()).toContain('$25');
    expect(text()).toContain('30 mins');
    expect(text()).toContain('Beard Trim');
    expect(text()).toContain('Shape and line-up');
    expect(text()).not.toContain('No services in the catalog yet');
  });

  it('shows an empty state for an empty catalog', async () => {
    await respond([]);
    expect(text()).toContain('No services in the catalog yet');
  });

  it('shows the error instead of the list when the request fails', async () => {
    await respond({ message: 'boom' }, 500);
    expect(text()).toContain('Could not load service catalog.');
    expect(text()).not.toContain('No services in the catalog yet');
  });

  it('treats a response that breaks the contract as an error', async () => {
    await respond([{ id: 1, name: 'Classic Haircut' }]);
    expect(text()).toContain('Could not load service catalog.');
  });

  describe('retired services', () => {
    const restoreButton = () =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
        (b) => b.textContent?.includes('Restor'), // "Restore", or "Restoring…" while in flight
      ) as HTMLButtonElement | undefined;

    it('lists the retired services separately from the menu', async () => {
      await respond([], 200, { body: [retiredService] });

      expect(text()).toContain('Retired services');
      expect(text()).toContain('Old Fade');
      expect(restoreButton()).toBeTruthy();
    });

    it('says so when nothing is retired', async () => {
      await respond([]);

      expect(text()).toContain('No retired services.');
      expect(restoreButton()).toBeUndefined();
    });

    it('shows the failure with a retry when the list cannot be loaded', async () => {
      await respond([], 200, { body: { message: 'boom' }, status: 500 });

      expect(text()).toContain('Could not load retired services.');
      const retry = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
      ).find((b) => b.textContent?.includes('Retry'));
      retry!.click();
      fixture.detectChanges();
      flush('/api/v1/catalog/retired', [retiredService]);
      await fixture.whenStable();
      fixture.detectChanges();
      expect(text()).toContain('Old Fade');
    });

    it('restores a service, then refreshes the menu and the retired list', async () => {
      await respond([], 200, { body: [retiredService] });

      restoreButton()!.click();
      fixture.detectChanges();
      const post = httpMock.expectOne('/api/v1/catalog/7/restore');
      expect(post.request.method).toBe('POST');
      expect(restoreButton()!.disabled).toBe(true);
      post.flush({ ...retiredService, description: 'back' });
      fixture.detectChanges();

      // The restored service moves from the retired list to the menu.
      flush('/api/v1/catalog', [{ ...retiredService, description: 'back' }]);
      flush('/api/v1/catalog/retired', []);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(text()).toContain('Old Fade is bookable again.');
      expect(text()).toContain('No retired services.');
    });

    it('keeps the list on screen during a reload, and the result only for this visit', async () => {
      await respond([], 200, { body: [retiredService] });
      const store = TestBed.inject(RetiredServicesStore);
      store.actionSuccessMessage.set('Old Fade is bookable again.');
      store.loadRetired();
      fixture.detectChanges();
      expect(text()).toContain('Old Fade');
      expect(text()).not.toContain('Loading retired');
      flush('/api/v1/catalog/retired', [retiredService]);
      await fixture.whenStable();

      fixture.destroy();
      expect(store.actionSuccessMessage()).toBeNull();
    });

    it('shows one result at a time: a restore replaces what the menu reported', async () => {
      await respond([], 200, { body: [retiredService] });
      fixture.componentInstance['actionSuccess'].set('Classic Haircut updated.');
      fixture.detectChanges();
      restoreButton()!.click();
      fixture.detectChanges();
      expect(text()).not.toContain('Classic Haircut updated.');
      httpMock.expectOne('/api/v1/catalog/7/restore').flush(null, { status: 500, statusText: 'x' });
    });

    it('drops the answer of a restore after the session ended', async () => {
      await respond([], 200, { body: [retiredService] });
      restoreButton()!.click();
      const post = httpMock.expectOne('/api/v1/catalog/7/restore');
      TestBed.inject(AuthState).clear();
      expect(post.cancelled).toBe(true);
    });

    it('keeps the service listed and shows the error when a restore fails', async () => {
      await respond([], 200, { body: [retiredService] });

      restoreButton()!.click();
      flush('/api/v1/catalog/7/restore', { message: 'Service not found with id: 7' }, 404);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(text()).toContain('Service not found with id: 7');
      expect(text()).toContain('Old Fade');
      expect(restoreButton()!.disabled).toBe(false);
    });
  });

  describe('creating, editing and retiring', () => {
    const classic = {
      id: 1,
      name: 'Classic Haircut',
      price: 25,
      durationMinutes: 30,
      category: 'hair',
      description: 'Scissors and comb',
    };
    const el = () => fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      Array.from(el().querySelectorAll('button')).find((b) =>
        b.textContent?.replace(/\s+/g, ' ').trim().startsWith(label),
      ) as HTMLButtonElement;
    const click = (label: string) => {
      button(label).click();
      fixture.detectChanges();
    };
    const field = (id: string) => el().querySelector<HTMLInputElement>(`#service-${id}`)!;
    const type = (id: string, value: string) => {
      field(id).value = value;
      field(id).dispatchEvent(new Event('input'));
    };
    /** The menu and the retired list are asked for again after a change. */
    const reload = async (menu: object[], retired: object[] = []) => {
      fixture.detectChanges();
      flush('/api/v1/catalog', menu);
      flush('/api/v1/catalog/retired', retired);
      await fixture.whenStable();
      fixture.detectChanges();
    };

    beforeEach(() => respond([classic]));

    it('creates a service from the form and shows it on the menu', async () => {
      click('Create service');
      type('name', '  Hot Towel Shave ');
      type('price', '32.50');
      type('duration', '45');
      type('category', 'beard');
      click('Save service');

      const post = httpMock.expectOne('/api/v1/catalog');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        name: 'Hot Towel Shave',
        price: 32.5,
        durationMinutes: 45,
        category: 'beard',
        description: '',
      });
      expect(button('Saving').closest('fieldset')!.disabled).toBe(true);
      const created = { ...post.request.body, id: 2 };
      post.flush(created);
      fixture.detectChanges();
      // The menu stays on screen while it is read again.
      expect(text()).toContain('Classic Haircut');
      expect(text()).not.toContain('Loading');
      await reload([classic, created]);

      expect(text()).toContain('Hot Towel Shave created.');
      expect(field('name')).toBeNull();
      expect(button('Edit Hot Towel Shave')).toBeDefined();
    });

    it.each([
      ['name', ' ', 'Service name is required'],
      ['price', '0', 'Price must be positive'],
      ['duration', '20.5', 'Duration must be a whole number'],
    ])('refuses an invalid %s without a request', (id, value, message) => {
      click('Edit Classic Haircut');
      type(id, value);
      click('Save service');

      httpMock.expectNone('/api/v1/catalog/1');
      expect(text()).toContain(message);
      expect(field('name')).not.toBeNull();
    });

    it('edits a service, starting from its current details', async () => {
      click('Edit Classic Haircut');
      expect(
        ['name', 'price', 'duration', 'category', 'description'].map((f) => field(f).value),
      ).toEqual(['Classic Haircut', '25', '30', 'hair', 'Scissors and comb']);
      type('price', '28');
      click('Save service');

      const put = httpMock.expectOne('/api/v1/catalog/1');
      expect(put.request.method).toBe('PUT');
      const { id: _, ...details } = classic;
      expect(put.request.body).toEqual({ ...details, price: 28 });
      put.flush({ ...classic, price: 28 });
      await reload([{ ...classic, price: 28 }]);

      expect(text()).toContain('Classic Haircut updated.');
      expect(text()).toContain('$28');
    });

    it('keeps the form and what was typed when saving fails', () => {
      click('Edit Classic Haircut');
      type('name', 'Taken Name');
      click('Save service');
      flush('/api/v1/catalog/1', { message: 'A service with this name exists.' }, 409);
      TestBed.tick();
      httpMock.expectOne('/api/v1/catalog').flush([]); // read again: someone else may have changed it
      fixture.detectChanges();

      expect(text()).toContain('A service with this name exists.');
      expect(field('name').value).toBe('Taken Name');
      expect(button('Save service').closest('fieldset')!.disabled).toBe(false);
    });

    it('retires a service only after confirmation', async () => {
      click('Retire Classic Haircut');
      expect(text()).toContain('Retire Classic Haircut?');
      click('Cancel');
      httpMock.expectNone('/api/v1/catalog/1');

      click('Retire Classic Haircut');
      click('Confirm retire');
      const remove = httpMock.expectOne('/api/v1/catalog/1');
      expect(remove.request.method).toBe('DELETE');
      remove.flush(null);
      await reload([], [classic]);

      expect(text()).toContain('Classic Haircut removed from the booking menu.');
      expect(button('Edit Classic Haircut')).toBeUndefined();
      expect(button('Restore Classic Haircut')).toBeDefined();
    });

    it('moves the focus into the form and the question, and back when they close', () => {
      document.body.appendChild(el());
      const press = (label: string) => {
        button(label).focus();
        click(label);
        TestBed.tick();
      };
      const focused = () => document.activeElement as HTMLElement;
      press('Edit Classic Haircut');
      expect(focused().id).toBe('service-editor-heading');
      press('Cancel');
      expect(focused()).toBe(button('Edit Classic Haircut'));

      press('Retire Classic Haircut');
      expect(focused().id).toBe('retire-heading');
      press('Cancel');
      expect(focused()).toBe(button('Retire Classic Haircut'));
      el().remove();
    });

    it('goes to the section heading when the button that opened the question is gone', async () => {
      document.body.appendChild(el());
      button('Retire Classic Haircut').focus();
      click('Retire Classic Haircut');
      TestBed.tick();
      button('Confirm retire').focus();
      click('Confirm retire');
      httpMock.expectOne('/api/v1/catalog/1').flush(null);
      (document.activeElement as HTMLElement).blur();
      button('Retire Classic Haircut').remove();
      await reload([], [classic]);
      expect(document.activeElement?.id).toBe('service-catalog-heading');
      el().remove();
    });

    it('keeps the service on the menu when retiring fails', () => {
      click('Retire Classic Haircut');
      click('Confirm retire');
      flush('/api/v1/catalog/1', {}, 500);
      fixture.detectChanges();

      expect(text()).toContain('Could not retire Classic Haircut. Please try again.');
      expect(button('Edit Classic Haircut')).toBeDefined();
      expect(button('Confirm retire').disabled).toBe(false);
    });
  });
});
