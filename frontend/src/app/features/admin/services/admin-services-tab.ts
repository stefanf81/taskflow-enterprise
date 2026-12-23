import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { serviceItemSchema } from '@taskflow/schemas';
import { CatalogApi } from '../../../core/api/catalog-api';
import { extractApiError } from '../../../core/api/extract-api-error';
import { formatUsd } from '../../../core/format';
import { ServiceCatalogStore } from '../../../core/catalog/service-catalog.store';
import { ServiceItem } from '../../../types/api';
import { RetiredServicesStore } from './retired-services.store';
import { injectPanelFocus } from './panel-focus';
import { AdminRetailProducts } from './admin-retail-products';
import { AdminAnnouncement } from './admin-announcement';
import { packageIcon } from '../../../core/ui/icons/package';
import { timerIcon } from '../../../core/ui/icons/timer';
import { Icon } from '../../../core/ui/icon';
import { Button } from '../../../core/ui/button';
import { Alert } from '../../../core/ui/alert';
import { EmptyState } from '../../../core/ui/empty-state';

interface ServiceDraft {
  name: string;
  price: string;
  durationMinutes: string;
  category: string;
  description: string;
}

const emptyDraft = (): ServiceDraft => ({
  name: '',
  price: '',
  durationMinutes: '',
  category: '',
  description: '',
});

/** Owner dashboard · service catalog tab: the menu, and the retired services that can be restored. */
@Component({
  selector: 'app-admin-services-tab',
  imports: [Icon, Button, Alert, EmptyState, AdminRetailProducts, AdminAnnouncement],
  templateUrl: './admin-services-tab.html',
})
export class AdminServicesTab {
  protected readonly icons = {
    package: packageIcon,
    timer: timerIcon,
  };
  private readonly catalogApi = inject(CatalogApi);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly catalogStore = inject(ServiceCatalogStore);

  protected readonly retiredStore = inject(RetiredServicesStore);

  private readonly focus = injectPanelFocus();

  protected readonly editorOpen = signal(false);
  protected readonly editingId = signal<number | null>(null);
  /** The version the edit started from, so a change someone else made since is not undone. */
  private editingVersion: number | undefined;
  protected readonly draft = signal<ServiceDraft>(emptyDraft());
  protected readonly retiring = signal<ServiceItem | null>(null);
  protected readonly isSaving = signal(false);
  protected readonly pending = computed(
    () => this.isSaving() || this.retiredStore.restoringId() !== null,
  );
  protected readonly actionError = signal<string | null>(null);
  protected readonly actionSuccess = signal<string | null>(null);
  protected readonly formatUsd = formatUsd;

  constructor() {
    // The store outlives the section: its last result does not wait for the next visit.
    this.destroyRef.onDestroy(() => this.retiredStore.clearMessages());
  }

  protected openEditor(service?: ServiceItem): void {
    if (this.pending()) return;
    this.editingId.set(service?.id ?? null);
    this.editingVersion = service?.version;
    this.draft.set(
      service
        ? {
            name: service.name,
            price: String(service.price),
            durationMinutes: String(service.durationMinutes),
            category: service.category,
            description: service.description,
          }
        : emptyDraft(),
    );
    this.actionError.set(null);
    this.retiring.set(null);
    this.editorOpen.set(true);
    this.focus.moveTo('service-editor-heading');
  }

  protected closeEditor(): void {
    this.editorOpen.set(false);
    this.focus.restore('service-catalog-heading');
  }

  protected openRetire(service: ServiceItem): void {
    this.editorOpen.set(false);
    this.actionError.set(null);
    this.retiring.set(service);
    this.focus.moveTo('retire-heading');
  }

  protected closeRetire(): void {
    this.retiring.set(null);
    this.focus.restore('service-catalog-heading');
  }

  protected restore(service: ServiceItem): void {
    this.clearResults();
    this.retiredStore.restore(service);
  }

  /** One result at a time: a new action replaces what an earlier one reported, here or below. */
  private clearResults(): void {
    this.actionError.set(null);
    this.actionSuccess.set(null);
    this.retiredStore.clearMessages();
  }

  protected updateDraft(field: keyof ServiceDraft, value: string): void {
    this.draft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected save(event: Event): void {
    event.preventDefault();
    if (this.pending()) return;
    const draft = this.draft();
    const parsed = serviceItemSchema.safeParse({
      ...draft,
      price: Number(draft.price),
      durationMinutes: Number(draft.durationMinutes),
      version: this.editingVersion,
    });
    if (!parsed.success) {
      this.actionError.set(parsed.error.issues[0]?.message ?? 'Please check the service details.');
      return;
    }
    this.isSaving.set(true);
    this.clearResults();
    const id = this.editingId();
    const request =
      id === null
        ? this.catalogApi.createService(parsed.data)
        : this.catalogApi.updateService(id, parsed.data);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (saved) => {
        this.isSaving.set(false);
        this.closeEditor();
        this.actionSuccess.set(`${saved.name} ${id === null ? 'created' : 'updated'}.`);
        this.catalogStore.upsertService(saved);
        this.retiredStore.loadRetired();
      },
      error: (error) => {
        this.isSaving.set(false);
        this.actionError.set(
          extractApiError(error, 'Could not save the service. Please try again.'),
        );
        // Changed by someone else: opening it again must show (and start from) the current one.
        if (error?.status === 409) this.catalogStore.loadServices();
      },
    });
  }

  protected confirmRetire(): void {
    const service = this.retiring();
    if (!service || this.pending()) return;
    this.isSaving.set(true);
    this.clearResults();
    this.catalogApi
      .retireService(service.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isSaving.set(false);
          this.closeRetire();
          this.actionSuccess.set(`${service.name} removed from the booking menu.`);
          this.catalogStore.removeService(service.id);
          this.retiredStore.loadRetired();
        },
        error: (error) => {
          this.isSaving.set(false);
          this.actionError.set(
            extractApiError(error, `Could not retire ${service.name}. Please try again.`),
          );
        },
      });
  }
}
