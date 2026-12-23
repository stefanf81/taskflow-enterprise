import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { form, required, FormField } from '@angular/forms/signals';
import { AdminWeeklySchedule } from './admin-weekly-schedule';
import { AppointmentActions } from '../appointment-actions';
import { BarberStore } from '../barber.store';
import { formatLocalDate } from '../../../core/time-utils';
import { banIcon } from '../../../core/ui/icons/ban';
import { calendarIcon } from '../../../core/ui/icons/calendar';
import { Icon } from '../../../core/ui/icon';
import { Button } from '../../../core/ui/button';
import { Alert } from '../../../core/ui/alert';
import { EmptyState } from '../../../core/ui/empty-state';
import { BarberTimeOff, SchedulePreviewResponse } from '../../../types/api';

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
  private readonly timeOffPreview = signal<{
    barberId: number;
    model: TimeOffFormModel;
    result: SchedulePreviewResponse;
  } | null>(null);
  protected readonly currentTimeOffPreview = computed(() => {
    const preview = this.timeOffPreview();
    return preview?.barberId === this.selectedBarberId() && preview.model === this.timeOffModel()
      ? preview
      : null;
  });
  protected readonly confirmCancellation = linkedSignal(() => {
    this.currentTimeOffPreview();
    return false;
  });
  protected readonly timeOffForm = form(this.timeOffModel, (f) => {
    required(f.startDate);
    required(f.endDate);
  });
  private readonly timeOffHeading = viewChild<ElementRef<HTMLElement>>('timeOffHeading');
  protected readonly newBarberName = signal('');
  protected readonly newBarberEmail = signal('');
  protected readonly newBarberPhone = signal('');

  constructor() {
    this.barberStore.showDetails(inject(DestroyRef));
  }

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
    if (this.selectedBarberId() !== id) this.timeOffPreview.set(null);
    this.barberStore.selectBarber(id);
  }

  async addTimeOff(): Promise<void> {
    if (this.isSaving() || this.currentTimeOffPreview()) return;
    const model = this.timeOffModel();
    if (!model.startDate || !model.endDate) {
      this.barberStore.actionErrorMessage.set('Start and end dates are required.');
      return;
    }
    // Time off belongs to one barber; the store would otherwise drop the request without a word.
    const barberId = this.selectedBarberId();
    if (!barberId) {
      this.barberStore.actionErrorMessage.set('Add a barber first, then select them on the left.');
      return;
    }
    const result = await this.barberStore.previewTimeOff(barberId, model);
    if (!result || this.selectedBarberId() !== barberId || this.timeOffModel() !== model) return;
    if (result.conflictCount > 0) {
      this.timeOffPreview.set({ barberId, model, result });
    } else {
      await this.saveTimeOff(barberId, model, result);
    }
  }

  protected async saveConfirmedTimeOff(): Promise<void> {
    const preview = this.currentTimeOffPreview();
    if (!preview || !this.confirmCancellation() || this.isSaving()) return;
    await this.saveTimeOff(preview.barberId, preview.model, preview.result);
  }

  private async saveTimeOff(
    barberId: number,
    model: TimeOffFormModel,
    result: SchedulePreviewResponse,
  ): Promise<void> {
    const saved = await this.barberStore.addTimeOff(
      { ...model, expectedConflicts: result.conflictsRevision },
      result.conflictCount,
    );
    // A refused save needs a fresh review; keep the dates so the owner can try again.
    this.timeOffPreview.set(null);
    if (saved) {
      if (this.selectedBarberId() === barberId && this.timeOffModel() === model) {
        this.timeOffModel.set({ startDate: '', endDate: '', reason: '' });
      }
      if (result.conflictCount > 0) this.appointmentActions.changedHere();
    }
  }

  protected async removeTimeOff(timeOff: BarberTimeOff): Promise<void> {
    if (this.isSaving()) return;
    const period = `${formatLocalDate(timeOff.startDate)} – ${formatLocalDate(timeOff.endDate)}`;
    if (
      !confirm(
        `Remove the time off ${period}? Customers can book these days again. ` +
          'Bookings it cancelled stay cancelled.',
      )
    ) {
      return;
    }
    // The entry's button goes away with it: continue at the list's heading.
    if (await this.barberStore.removeTimeOff(timeOff.id)) {
      this.timeOffHeading()?.nativeElement.focus();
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
