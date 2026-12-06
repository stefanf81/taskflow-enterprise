import { Component, inject, signal } from '@angular/core';
import { form, required, FormField } from '@angular/forms/signals';
import { AdminWeeklySchedule } from './admin-weekly-schedule';
import { AppointmentActions } from './appointment-actions';
import { BarberStore } from './barber.store';
import { formatLocalDate } from '../../core/time-utils';
import { banIcon } from '../../core/ui/icons/ban';
import { calendarIcon } from '../../core/ui/icons/calendar';
import { Icon } from '../../core/ui/icon';
import { Button } from '../../core/ui/button';
import { Alert } from '../../core/ui/alert';
import { EmptyState } from '../../core/ui/empty-state';

interface TimeOffFormModel {
  startDate: string;
  endDate: string;
  reason: string;
}

/** Owner dashboard · barbers, their weekly hours and time off (Signal Forms). */
@Component({
  selector: 'app-admin-schedules-tab',
  imports: [FormField, AdminWeeklySchedule, Icon, Button, Alert, EmptyState],
  templateUrl: './admin-schedules-tab.html',
})
export class AdminSchedulesTab {
  protected readonly icons = {
    ban: banIcon,
    calendar: calendarIcon,
  };
  private readonly barberStore = inject(BarberStore);
  private readonly appointmentActions = inject(AppointmentActions);

  protected readonly barbersList = this.barberStore.barbers;
  protected readonly timeOffs = this.barberStore.timeOffs;
  protected readonly selectedBarberId = this.barberStore.selectedBarberId;
  readonly timeOffActionError = this.barberStore.actionErrorMessage;
  protected readonly timeOffActionSuccess = this.barberStore.actionSuccessMessage;
  protected readonly isSaving = this.barberStore.isSaving;
  protected readonly loadError = this.barberStore.errorMessage;

  readonly timeOffModel = signal<TimeOffFormModel>({ startDate: '', endDate: '', reason: '' });
  protected readonly timeOffForm = form(this.timeOffModel, (f) => {
    required(f.startDate);
    required(f.endDate);
  });
  protected readonly newBarberName = signal('');
  protected readonly newBarberEmail = signal('');
  protected readonly newBarberPhone = signal('');

  async createBarber(): Promise<void> {
    const name = this.newBarberName().trim();
    if (!name) {
      this.barberStore.actionErrorMessage.set('Barber name is required.');
      return;
    }
    this.barberStore.actionSuccessMessage.set(null);
    const created = await this.barberStore.createBarber({
      name,
      email: this.newBarberEmail().trim(),
      phone: this.newBarberPhone().trim(),
    });
    if (created) {
      this.newBarberName.set('');
      this.newBarberEmail.set('');
      this.newBarberPhone.set('');
    }
  }

  protected selectAdminBarber(id: number): void {
    this.barberStore.selectBarber(id);
  }

  async addTimeOff(): Promise<void> {
    const model = this.timeOffModel();
    if (!model.startDate || !model.endDate) {
      this.barberStore.actionErrorMessage.set('Start and end dates are required.');
      return;
    }
    // Time off belongs to one barber; the store would otherwise drop the request without a word.
    if (!this.selectedBarberId()) {
      this.barberStore.actionErrorMessage.set('Add a barber first, then select them on the left.');
      return;
    }
    this.barberStore.actionSuccessMessage.set(null);
    const saved = await this.barberStore.addTimeOff({
      startDate: model.startDate,
      endDate: model.endDate,
      reason: model.reason,
    });
    // Reset ONLY after the server accepted the entry; on error the input stays so the
    // owner can correct it (the store already shows the server's message).
    if (saved) {
      this.timeOffModel.set({ startDate: '', endDate: '', reason: '' });
      // The server may have cancelled conflicting bookings: refresh the list and the calendar.
      this.appointmentActions.changedHere();
    }
  }

  protected retryLoad(): void {
    this.barberStore.loadBarbers();
    const barberId = this.selectedBarberId();
    if (barberId) {
      this.barberStore.loadTimeOffs(barberId);
      this.barberStore.loadSchedule();
    }
  }

  protected formatLocalDate(dateStr: string): string {
    return formatLocalDate(dateStr);
  }
}
