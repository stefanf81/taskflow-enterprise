import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AdminSchedulesTab } from './admin-schedules-tab';
import { AppointmentActions } from '../appointment-actions';
import { BarberStore } from '../barber.store';
import { AuthState } from '../../../core/auth/auth.state';

describe('AdminSchedulesTab', () => {
  let fixture: ComponentFixture<AdminSchedulesTab>;
  let component: AdminSchedulesTab;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AdminSchedulesTab],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    }).compileComponents();

    TestBed.inject(AuthState).applyRole('ROLE_ADMIN', 'admin');
    fixture = TestBed.createComponent(AdminSchedulesTab);
    component = fixture.componentInstance;
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();

    httpMock
      .match((r) => r.url.includes('/api/v1/barbers') && !r.url.includes('time-off'))
      .forEach((r) => r.flush([{ id: 1, name: 'Alex the Barber', email: '', phone: '' }]));
  });

  it('highlights the selected barber with real Tailwind classes', () => {
    const store = TestBed.inject(BarberStore);
    const card = (): HTMLElement =>
      fixture.nativeElement.querySelector('[aria-label="Select barber: Alex the Barber"]');
    const select = (id: number): void => {
      store.selectBarber(id);
      fixture.detectChanges();
      httpMock.match((r) => r.url.includes('/time-off')).forEach((r) => r.flush([]));
    };

    select(2);
    expect(card().classList).toContain('bg-zinc-900');
    expect(card().classList).toContain('border-white/5');
    expect(card().classList).not.toContain('bg-accent/20');

    select(1);
    expect(card().classList).toContain('bg-accent/20');
    expect(card().classList).toContain('border-accent');
    expect(card().classList).not.toContain('bg-zinc-900');
    // The static classes survive the [class] binding.
    expect(card().classList).toContain('p-4');
  });

  it('requires both dates before submitting time off', async () => {
    await component.addTimeOff();
    expect(component.timeOffActionError()).toBe('Start and end dates are required.');
    httpMock.expectNone((r) => r.url.includes('/time-off') && r.method === 'POST');
  });

  it('says why time off cannot be saved while no barber is selected', async () => {
    TestBed.inject(BarberStore).selectedBarberId.set(null);
    component.timeOffModel.set({ startDate: '2026-09-01', endDate: '2026-09-05', reason: '' });

    await component.addTimeOff();
    fixture.detectChanges();

    expect(component.timeOffActionError()).toBe(
      'Add a barber first, then select them on the left.',
    );
    expect(fixture.nativeElement.textContent).toContain('Add a barber first');
    httpMock.expectNone((r) => r.url.includes('/time-off') && r.method === 'POST');
  });

  it('previews and saves time off immediately when no bookings will be cancelled', async () => {
    const store = TestBed.inject(BarberStore);
    store.selectBarber(1);
    let bookingsChanged = 0;
    TestBed.inject(AppointmentActions).changed.subscribe(() => bookingsChanged++);

    component.timeOffModel.set({
      startDate: '2026-09-01',
      endDate: '2026-09-05',
      reason: 'Vacation',
    });
    const saving = component.addTimeOff();

    httpMock
      .expectOne('/api/v1/barbers/1/time-off/preview')
      .flush({ conflictCount: 0, conflictsRevision: 'no-conflicts' });
    await Promise.resolve();
    await Promise.resolve();
    const req = httpMock.expectOne('/api/v1/barbers/1/time-off');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      startDate: '2026-09-01',
      endDate: '2026-09-05',
      reason: 'Vacation',
      expectedConflicts: 'no-conflicts',
    });
    // Not reset while the request is still in flight.
    expect(component.timeOffModel().startDate).toBe('2026-09-01');

    req.flush({ id: 9, startDate: '2026-09-01', endDate: '2026-09-05', reason: 'Vacation' });
    await saving;

    expect(component.timeOffModel().startDate).toBe('');
    expect(component.timeOffModel().reason).toBe('');
    expect(bookingsChanged).toBe(0);
    httpMock.match(() => true);
  });

  it('removes time off after a confirmation and reloads the list', async () => {
    const store = TestBed.inject(BarberStore);
    store.selectBarber(1);
    fixture.detectChanges();
    const timeOffUrl = '/api/v1/barbers/1/time-off';
    const entry = { id: 9, startDate: '2026-09-01', endDate: '2026-09-05', reason: 'Vacation' };
    httpMock.match(timeOffUrl).forEach((r) => r.flush([entry]));
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const remove = () =>
      root.querySelector<HTMLButtonElement>('button[aria-label^="Remove time off"]');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    remove()!.click();
    httpMock.expectNone((r) => r.method === 'DELETE');

    confirmSpy.mockReturnValue(true);
    remove()!.click();
    httpMock
      .expectOne((r) => r.method === 'DELETE' && r.url === `${timeOffUrl}/9`)
      .flush(null, { status: 204, statusText: 'No Content' });
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    httpMock.match(timeOffUrl).forEach((r) => r.flush([]));
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();

    expect(remove()).toBeNull();
    expect(root.textContent).toContain('Time off removed.');
    expect(document.activeElement?.textContent).toContain('Scheduled');
    confirmSpy.mockRestore();
  });

  it('requires an explicit confirmation, then keeps the dates for a fresh review after a conflict', async () => {
    const store = TestBed.inject(BarberStore);
    store.selectBarber(1);

    component.timeOffModel.set({
      startDate: '2026-09-01',
      endDate: '2026-09-05',
      reason: 'Vacation',
    });
    const reviewing = component.addTimeOff();
    httpMock
      .expectOne('/api/v1/barbers/1/time-off/preview')
      .flush({ conflictCount: 2, conflictsRevision: 'conflicts' });
    await reviewing;
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('This time off cancels 2 bookings');
    httpMock.expectNone((r) => r.url.endsWith('/time-off') && r.method === 'POST');
    const save = Array.from(root.querySelectorAll('button')).find((button) =>
      button.textContent.includes('Save time off and cancel bookings'),
    )!;
    expect(save.disabled).toBe(true);

    // The weekly schedule has checkboxes too; use the one in the time-off confirmation.
    const confirmation = save.parentElement!.querySelector<HTMLInputElement>('input')!;
    confirmation.click();
    fixture.detectChanges();
    expect(save.disabled).toBe(false);
    save.click();
    const request = httpMock.expectOne((r) => r.url.endsWith('/time-off') && r.method === 'POST');
    expect(request.request.body.expectedConflicts).toBe('conflicts');
    request.flush({ message: 'Bookings changed' }, { status: 409, statusText: 'Conflict' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(store.actionErrorMessage()).toBe('Bookings changed');
    expect(root.textContent).not.toContain('Confirm these cancellations');
    expect(component.timeOffModel()).toEqual({
      startDate: '2026-09-01',
      endDate: '2026-09-05',
      reason: 'Vacation',
    });
  });
});
