import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  isDevMode,
  signal,
  untracked,
} from '@angular/core';
import { httpResource } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { form, required } from '@angular/forms/signals';
import { appointmentCreateSchema } from '@taskflow/schemas';
import {
  NO_PREFERENCE_BARBER,
  closedDaysMessage,
  isWithinBookingWindow,
  openSlotsOn,
} from '@taskflow/domain';
import { AppointmentItem } from '../../types/api';
import {
  DEFAULT_TIME_SLOTS,
  type WallClock,
  computeEstimatedEndTime,
  isSlotInPast,
  msUntilNextMidnight,
  toLocalDateString,
} from '../../core/time-utils';
import { AppointmentsApi } from '../../core/api/appointments-api';
import { extractApiError } from '../../core/api/extract-api-error';
import { formatUsd } from '../../core/format';
import { AuthState } from '../../core/auth/auth.state';
import { ServiceCatalogStore } from '../../core/catalog/service-catalog.store';
import { CustomerStore } from '../../core/customer/customer.store';
import { isServerRender } from '../../core/platform';
import { refreshResource, safeResourceValue } from '../../core/resource-utils';
import { ReviewStore } from '../../core/reviews/review.store';
import { SessionEvents } from '../../core/session-events';
import { ShopClock } from '../../core/shop-clock';
import { FlashMessages } from '../../core/ui/flash-messages';
import * as calendar from './booking-calendar';
import { LookbookSelectionBus } from './lookbook-selection';
import { newIdempotencyKey } from './idempotency-key';
import { ALL_CATEGORIES, categoryKey, categoryOptions } from './service-categories';
import { PublicBarberStore } from './public-barber.store';
import { toStylistProfiles } from './stylist-card/stylist-profiles';

/** Model shape for the Signal Forms booking wizard. */
export interface BookingFormModel {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  barberName: string;
  bookingDate: string;
  bookingTime: string;
  serviceType: string;
}

/** Steps of the booking wizard, in order (1-based in the store and the template). */
export const WIZARD_STEPS = [
  'Select Treatment',
  'Choose Your Stylist',
  'Pick Date & Available Slot',
  'Customer Info & Submit',
] as const;

const WIZARD_STEP_COUNT = WIZARD_STEPS.length;

/**
 * The "No Preference" choice. It is sent as the barber name; the server resolves it to a real
 * barber (for availability: across all barbers; for a booking: inside the booking transaction).
 */
export const NO_PREFERENCE_LABEL = NO_PREFERENCE_BARBER;

/** A booking request with what a retry needs: its Idempotency-Key and the price agreed to. */
interface BookingAttempt {
  payload: BookingFormModel;
  key: string;
  total: number;
  emailCode?: string;
}

/**
 * Statuses that leave open whether the booking was made: no answer at all (offline, a timeout), or
 * the proxy's word that it got none from the server.
 */
const NO_ANSWER_STATUSES: readonly (number | undefined)[] = [0, 502, 504];
const BOOKING_EMAIL_CODE = /^[A-Za-z0-9_-]{16}$/;

const NO_CONTACT = { customerName: '', customerEmail: '', customerPhone: '' };

/**
 * Guest booking wizard state machine.
 *
 * Owns the Signal Form model, the 4-step navigation, slot availability (an `httpResource` keyed
 * on barber, date and service) and submission, so the step components stay presentational. The
 * calendar rules are pure functions in `booking-calendar.ts`; banner messages go to the app-wide
 * `FlashMessages`.
 */
@Injectable({ providedIn: 'root' })
export class BookingStore {
  private readonly appointmentsApi = inject(AppointmentsApi);
  private readonly catalogStore = inject(ServiceCatalogStore);
  private readonly publicBarberStore = inject(PublicBarberStore);
  private readonly reviewStore = inject(ReviewStore);
  private readonly authState = inject(AuthState);
  private readonly customerStore = inject(CustomerStore);
  private readonly sessionEvents = inject(SessionEvents);
  private readonly shopClock = inject(ShopClock);
  private readonly flash = inject(FlashMessages);
  private readonly lookbookSelection = inject(LookbookSelectionBus);
  private readonly destroyRef = inject(DestroyRef);
  // Build-time prerendering has no backend (the wizard is prerendered on `/`).
  private readonly prerendering = isServerRender();

  readonly noPreferenceLabel = NO_PREFERENCE_LABEL;
  readonly timeSlots = DEFAULT_TIME_SLOTS;
  readonly services = this.catalogStore.services;

  // Load failures of the data the wizard depends on (the lists themselves are error-safe
  // and simply empty), so steps 1 and 2 can say "could not load" with a retry instead of
  // rendering an unexplained blank list.
  readonly catalogError = this.catalogStore.errorMessage;
  readonly catalogLoaded = this.catalogStore.hasLoaded;
  readonly rosterLoading = this.publicBarberStore.isLoading;
  readonly rosterError = this.publicBarberStore.errorMessage;

  // Booking form model + validation (Angular 22 Signal Forms).
  readonly bookingModel = signal<BookingFormModel>({
    ...NO_CONTACT,
    barberName: NO_PREFERENCE_LABEL,
    bookingDate: '',
    bookingTime: '',
    // Chosen from the catalog (see the constructor): a hard-coded name would break the
    // wizard as soon as that service is retired or renamed.
    serviceType: '',
  });

  readonly bookingForm = form(this.bookingModel, (f) => {
    required(f.customerName);
    required(f.customerEmail);
    required(f.customerPhone);
    required(f.bookingDate);
    required(f.bookingTime);
  });

  // Per-field views of the model. The availability lookup is keyed on them, so typing a contact
  // detail (a new model object) never restarts it: these only change when the value does.
  readonly bookingBarber = computed(() => this.bookingModel().barberName);
  readonly bookingDate = computed(() => this.bookingModel().bookingDate);
  readonly bookingTime = computed(() => this.bookingModel().bookingTime);
  readonly bookingService = computed(() => this.bookingModel().serviceType);

  // Wizard navigation, catalog browsing and submission state.
  readonly activeStep = signal<number>(1);
  readonly selectedCategory = signal<string>('all');
  readonly serviceSearchQuery = signal<string>('');
  readonly isSubmitting = signal<boolean>(false);
  readonly showReceiptModal = signal<boolean>(false);
  readonly lastBookedAppointment = signal<AppointmentItem | null>(null);
  /**
   * Price of the booking behind the open receipt, captured at SUBMIT time. The
   * live `checkoutTotal` cannot be used for the receipt: the form is reset the
   * moment the booking succeeds, which flips the selected service back to the
   * catalog's first entry (and with it the displayed price).
   */
  readonly lastBookedTotal = signal<number>(0);

  /**
   * "Now" on the shop's wall clock (its time zone, as the server judges bookings; the visitor's
   * own clock until the zone is known). A signal — not a bare
   * `new Date()` inside a computed — so the date carousel and the slot grid move
   * on when the wizard is re-entered, the tab becomes visible again, or local
   * midnight passes. See {@link watchToday} / {@link refreshToday}.
   */
  readonly now = signal<WallClock>(this.shopClock.now());
  readonly today = computed(() => toLocalDateString(this.now()));
  /** Booking window and opening days, from the backend (`ShopClock`). */
  readonly shopRules = this.shopClock.rules;
  /** Every day a booking can be made on, today first (the date carousel pages through them). */
  private readonly bookableDays = computed(() =>
    calendar.bookableDays(this.now(), this.timeSlots, this.shopRules()),
  );
  /** Carousel page the visitor asked for; clamped by {@link dayPage} when the window shrinks. */
  private readonly requestedDayPage = signal(0);
  readonly dayPageCount = computed(() => calendar.dayPageCount(this.bookableDays().length));
  readonly dayPage = computed(() =>
    Math.min(this.requestedDayPage(), Math.max(0, this.dayPageCount() - 1)),
  );
  /** The days on the carousel's current page: the next seven bookable days on the first page. */
  readonly upcomingBookingDays = computed(() =>
    calendar.daysOfPage(this.bookableDays(), this.dayPage()),
  );
  readonly hasEarlierDays = computed(() => this.dayPage() > 0);
  readonly hasLaterDays = computed(() => this.dayPage() < this.dayPageCount() - 1);

  /** Read by the availability request so a retry can restart a lookup already in flight. */
  private readonly slotsRefreshTick = signal(0);

  /**
   * Slots of the selected barber and date that cannot be booked for the selected service.
   * Changing any of the three cancels the lookup in flight and starts a new one, so a slow
   * answer for an earlier date can never land on the current one (B4).
   */
  private readonly busySlotsResource = httpResource<string[]>(
    () => {
      const barberName = this.bookingBarber();
      const bookingDate = this.bookingDate();
      // Nothing to look up yet, a closed day (never selectable), or the backend-less prerender.
      if (
        this.prerendering ||
        !barberName ||
        !bookingDate ||
        calendar.isClosedDay(bookingDate, this.shopRules())
      ) {
        return undefined;
      }
      this.slotsRefreshTick();
      return this.appointmentsApi.busySlotsRequest(
        barberName,
        bookingDate,
        this.bookingService() || undefined,
      );
    },
    { defaultValue: [], parse: this.appointmentsApi.parseBusySlots },
  );

  /** Error-safe: empty while there is no answer for the current selection. */
  readonly busySlots = safeResourceValue(this.busySlotsResource, []);
  readonly isCheckingSlots = this.busySlotsResource.isLoading;
  /**
   * Set when the busy-slot lookup failed: availability is UNKNOWN, not "all free" (step 3 stays
   * blocked; the grid offers a retry). Null again while a retry runs.
   */
  readonly slotsError = computed(() => {
    if (this.busySlotsResource.isLoading()) return null;
    const err = this.busySlotsResource.error();
    return err ? extractApiError(err, 'Could not check availability. Please try again.') : null;
  });

  /** Email problem to show next to the field, or null when it is acceptable. */
  readonly emailError = computed(() => {
    const email = this.bookingModel().customerEmail.trim();
    if (!email) return 'Valid email address is required.';
    const result = appointmentCreateSchema.shape.customerEmail.safeParse(email);
    return result.success ? null : (result.error.issues[0]?.message ?? 'Invalid email format');
  });

  // Step 4 field messages only appear once a field was touched (blurred) or a submit was
  // attempted, so a freshly opened form does not fire a burst of role="alert" errors.
  readonly nameError = computed(() =>
    this.bookingForm.customerName().touched() && !this.bookingModel().customerName.trim()
      ? 'Full name is required.'
      : null,
  );
  readonly visibleEmailError = computed(() =>
    this.bookingForm.customerEmail().touched() ? this.emailError() : null,
  );
  readonly phoneError = computed(() =>
    this.bookingForm.customerPhone().touched() && !this.bookingModel().customerPhone.trim()
      ? 'Phone number is required.'
      : null,
  );

  // Stylist Profiles: API-driven roster (PublicBarberStore) joined with ratings.
  readonly stylistProfiles = computed(() =>
    toStylistProfiles(
      this.publicBarberStore.barbers(),
      this.reviewStore.ratings(),
      this.reviewStore.status(),
    ),
  );

  /** The category tabs: the categories the catalog really uses (the owner can add any). */
  readonly categoryOptions = computed(() => categoryOptions(this.services()));

  /** The tab in effect: the selected one, or All once the catalog no longer has it. */
  readonly activeCategory = computed(() => {
    const selected = this.selectedCategory();
    return this.categoryOptions().some((option) => option.value === selected)
      ? selected
      : ALL_CATEGORIES;
  });

  readonly filteredServices = computed(() => {
    const cat = this.activeCategory();
    const query = this.serviceSearchQuery().trim().toLowerCase();

    let list = this.services();
    if (cat !== ALL_CATEGORIES) {
      list = list.filter((s) => categoryKey(s.category) === cat);
    }
    if (query) {
      list = list.filter(
        (s) => s.name.toLowerCase().includes(query) || s.description.toLowerCase().includes(query),
      );
    }
    return list;
  });

  readonly selectedServiceObj = computed(() =>
    this.services().find((s) => s.name === this.bookingService()),
  );

  readonly selectionHiddenByFilter = computed(() => {
    const selected = this.selectedServiceObj();
    return !!selected && !this.filteredServices().includes(selected);
  });

  readonly estimatedEndTime = computed(() => {
    const svc = this.selectedServiceObj();
    const time = this.bookingTime();
    if (!svc || !time) return '';
    return computeEstimatedEndTime(time, svc.durationMinutes);
  });

  // Booking price summary. The backend does not model a platform fee, so the
  // receipt and the wizard summary show the catalog service price only.
  readonly checkoutTotal = computed(() => this.selectedServiceObj()?.price ?? 0);

  readonly formattedTotal = computed(() => formatUsd(this.checkoutTotal()));

  /**
   * Idempotency key for the current logical booking attempt. Generated on the
   * first submit (or when the payload changes) and retained across failures so
   * an ambiguous timeout + re-tap replays the original booking instead of
   * creating a second one. Cleared on success and on a 409 conflict.
   */
  private idempotencyKey: string | null = null;
  private idempotencyFingerprint: string | null = null;

  /**
   * The booking whose answer was lost. It may exist, and then its own slot shows as taken: the
   * wizard offers to send it again with the same key, which the server answers with the original.
   */
  private readonly unconfirmed = signal<BookingAttempt | null>(null);
  private readonly challengedEmail = signal<string | null>(null);
  private readonly needsRetryCode = signal(false);
  readonly unconfirmedNeedsEmailCode = this.needsRetryCode.asReadonly();
  readonly unconfirmedEmailCode = signal('');
  readonly bookingEmailCode = signal('');
  readonly needsBookingEmailCode = computed(
    () =>
      !this.unconfirmed() &&
      this.challengedEmail() === this.bookingModel().customerEmail.trim().toLowerCase(),
  );
  readonly unconfirmedBooking = computed(() => this.unconfirmed()?.payload ?? null);

  /** The slot of a refused submit, until the availability re-check that follows has answered. */
  private readonly refusedSlot = signal<{ barberName: string; date: string; time: string } | null>(
    null,
  );

  /** Contact details of the signed-in customer, re-applied whenever the form resets. */
  private sessionContact = NO_CONTACT;
  /** Re-arms {@link watchToday}'s midnight timer once `/public/shop` delivers the shop's zone. */
  private rearmMidnight: (() => void) | null = null;

  constructor() {
    // The lookbook lives on the landing page, which no longer imports this store (that static
    // import pulled Signal Forms and the wizard into the eager main.js). The bus holds the pick
    // in a signal, so one made before the wizard hydrated is applied here on construction.
    let lastLookbookSeq = 0;
    effect(() => {
      const pick = this.lookbookSelection.pick();
      if (!pick || pick.seq === lastLookbookSeq) return;
      // The wizard can now hydrate before the catalog has answered, and selectLookbookStyle
      // validates the style against it. Wait for the request to settle rather than reject a
      // style that is about to become valid; a failed catalog still reports "not available".
      if (this.catalogStore.isLoading()) return;
      lastLookbookSeq = pick.seq;
      untracked(() => this.selectLookbookStyle(pick.serviceName, pick.category, pick.serviceId));
    });

    // A refused submit re-checks availability. If the slot turns out to be taken, the time has to be
    // picked again: back to step 3. Any other refusal is about the details, so step 4 stays.
    effect(() => {
      const refused = this.refusedSlot();
      if (!refused || this.isCheckingSlots()) return;
      untracked(() => {
        this.refusedSlot.set(null);
        const { barberName, bookingDate, bookingTime } = this.bookingModel();
        if (
          this.activeStep() === 4 &&
          barberName === refused.barberName &&
          bookingDate === refused.date &&
          bookingTime === refused.time &&
          this.busySlots().includes(refused.time)
        ) {
          this.activeStep.set(3);
        }
      });
    });

    // The shop's zone arrives after the first render: re-read "now" in it and re-arm midnight.
    effect(() => {
      this.shopClock.timeZone();
      untracked(() => {
        this.refreshToday();
        this.rearmMidnight?.();
      });
    });

    effect(() => {
      this.shopRules();
      untracked(() => this.revalidateSelection());
    });

    // Keep the selection on a service the catalog really offers: preselect the first one
    // once the catalog loads, and fall back to it if the selected service was retired.
    effect(() => {
      const services = this.services();
      untracked(() => {
        const first = services[0];
        if (first && !services.some((s) => s.name === this.bookingService())) {
          this.bookingModel.update((m) => ({ ...m, serviceType: first.name }));
        }
      });
    });

    // Nothing of a guest or finished session may linger across sign-out on a shared device:
    // contact details, receipt (carries the customer's name and code), search and form.
    this.sessionEvents.sessionEnded.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.clearPersonalState();
      this.resetBookingForm();
    });

    // Signing in drops the same personal leftovers, but NOT the booking being made: a guest who
    // picks a service, a stylist and a slot and then signs in to book it under their account
    // keeps all of it and stays on their step (none of it is anyone's personal data). Only the
    // typed-in contact details go, so the previous visitor's name and e-mail cannot be submitted
    // by whoever just signed in; the portal re-fills them from the new session.
    this.sessionEvents.sessionStarted.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.clearPersonalState();
      this.serviceSearchQuery.set('');
      this.bookingModel.update((m) => ({ ...m, ...NO_CONTACT }));
      // The emptied contact fields must not show "required" errors before they are touched.
      this.bookingForm().reset();
    });
  }

  /** Drops what belongs to the visitor who was here before: remembered contact details, receipt. */
  private clearPersonalState(): void {
    this.sessionContact = NO_CONTACT;
    this.challengedEmail.set(null);
    this.bookingEmailCode.set('');
    this.showReceiptModal.set(false);
    this.lastBookedAppointment.set(null);
    this.lastBookedTotal.set(0);
    this.clearUnconfirmed();
  }

  retryCatalog(): void {
    this.catalogStore.loadServices();
  }

  retryRoster(): void {
    this.publicBarberStore.loadBarbers();
  }

  /** Re-checks availability (the grid's Retry button); restarts a lookup already in flight. */
  retrySlots(): void {
    refreshResource(this.busySlotsResource, this.slotsRefreshTick);
  }

  setServiceCategory(cat: string): void {
    this.selectedCategory.set(cat);
  }

  // A different service, stylist or date re-keys the availability lookup by itself (a longer
  // service may not fit where a shorter one does).
  selectService(name: string): void {
    this.bookingModel.update((m) => ({ ...m, serviceType: name }));
  }

  selectStylist(name: string): void {
    this.bookingModel.update((m) => ({ ...m, barberName: name }));
  }

  /**
   * Applies a lookbook card. The cards are fixed copy, but the owner edits the catalog, so a
   * card finds its service by id first (a renamed service keeps it), then by name in any case
   * (a service deleted and added again). Only a service the catalog offers can be booked: with
   * none, the guest gets the card's category (when the catalog still has it) to choose from.
   */
  selectLookbookStyle(serviceName: string, category: string, serviceId?: number): void {
    const services = this.services();
    const wanted = serviceName.toLowerCase();
    const service =
      services.find((s) => serviceId !== undefined && s.id === serviceId) ??
      services.find((s) => s.name.toLowerCase() === wanted);
    if (!service) {
      const key = categoryKey(category);
      this.selectedCategory.set(
        services.some((s) => categoryKey(s.category) === key) ? key : ALL_CATEGORIES,
      );
      this.flash.errorMessage.set(
        `${serviceName} is not available right now. Please choose a service from the list.`,
      );
      return;
    }
    this.bookingModel.update((m) => ({ ...m, serviceType: service.name }));
    this.selectedCategory.set(categoryKey(service.category));
    this.activeStep.set(2);
    this.flash.showSuccess(`Lookbook Style selected: ${service.name}! Choose your stylist next.`);
  }

  isStepValid(step: number): boolean {
    const m = this.bookingModel();
    if (step === 1) {
      return this.services().some((s) => s.name === m.serviceType);
    }
    if (step === 2) {
      return !!m.barberName;
    }
    if (step === 3) {
      return (
        !this.isSlotUnavailable(m.bookingTime) &&
        // Never validate against a stale or missing availability answer: while a lookup is
        // running there is no answer for this selection yet, and after a failed lookup
        // availability is unknown (the backend refuses conservatively too).
        !this.isCheckingSlots() &&
        !this.slotsError()
      );
    }
    if (step === 4) {
      return !!m.customerName.trim() && !this.emailError() && !!m.customerPhone.trim();
    }
    return false;
  }

  private readonly shopOpenSlots = computed(() =>
    openSlotsOn(this.bookingDate(), this.now(), this.shopRules(), this.timeSlots),
  );
  private readonly freeSlots = computed(() => {
    const busy = this.busySlots();
    return this.shopOpenSlots().filter((slot) => !busy.includes(slot));
  });
  readonly freeSlotGroups = computed(() => calendar.groupSlotsByPartOfDay(this.freeSlots()));

  /** The bookable day after the selected one ('' when it is the last, or none is selected). */
  readonly nextBookableDay = computed(() => {
    const days = this.bookableDays();
    const index = days.findIndex((day) => day.dateStr === this.bookingDate());
    return index < 0 ? '' : (days[index + 1]?.dateStr ?? '');
  });

  isSlotUnavailable(slot: string): boolean {
    return !this.freeSlots().includes(slot);
  }

  /** Whether `slot` on the selected date has already started (on the shop's wall clock). */
  isSlotPast(slot: string): boolean {
    return isSlotInPast(this.bookingDate(), slot, this.now());
  }

  /**
   * Re-reads the clock. Called on wizard entry, when the tab becomes visible again,
   * at local midnight, and when a date is picked. Drops a selection the new "now"
   * has invalidated (a date that passed, a same-day time that started).
   */
  refreshToday(): void {
    this.now.set(this.shopClock.now());
    this.revalidateSelection();
  }

  /**
   * Keeps "today" fresh for as long as `owner` lives: refreshes immediately, then on
   * `visibilitychange` and at every local midnight. The listener and timer are torn
   * down with `owner` (the wizard component), never leaked past it.
   */
  watchToday(owner: DestroyRef): void {
    this.refreshToday();
    if (typeof document === 'undefined') return;

    const onVisible = () => {
      if (document.visibilityState === 'visible') this.refreshToday();
    };
    document.addEventListener('visibilitychange', onVisible);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer !== undefined) clearTimeout(timer);
      // +1s so the refresh lands safely after midnight even with timer drift.
      timer = setTimeout(
        () => {
          this.refreshToday();
          arm();
        },
        msUntilNextMidnight(this.shopClock.timeZone()) + 1000,
      );
    };
    this.rearmMidnight = arm;
    arm();

    owner.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisible);
      if (timer !== undefined) clearTimeout(timer);
      if (this.rearmMidnight === arm) this.rearmMidnight = null;
    });
  }

  private revalidateSelection(): void {
    const m = this.bookingModel();
    if (!m.bookingDate) return;
    const open = this.shopOpenSlots();
    if (open.length === 0) {
      // Clearing the date also drops its availability lookup (the resource goes idle).
      this.bookingModel.update((model) => ({ ...model, bookingDate: '', bookingTime: '' }));
      this.flash.errorMessage.set(
        'The date you selected is no longer available. Please pick a new date.',
      );
      return;
    }
    // Keep an invalid time on the contact step until submit sends the customer back to choose.
    if (this.activeStep() < 4 && !open.includes(m.bookingTime)) {
      const firstFree = this.freeSlots()[0] ?? '';
      if (firstFree === m.bookingTime) return;
      this.bookingModel.update((model) => ({
        ...model,
        bookingTime: firstFree,
      }));
    }
  }

  /**
   * Whether the stepper may jump to `step`: any step already passed, or a later one whose
   * preceding steps are ALL valid (the wizard is gated; skipping an invalid step is not
   * allowed). Unreachable steps stay focusable in the tablist but are `aria-disabled`.
   */
  isStepReachable(step: number): boolean {
    if (step < 1 || step > WIZARD_STEP_COUNT) return false;
    if (step <= this.activeStep()) return true;
    for (let previous = 1; previous < step; previous++) {
      if (!this.isStepValid(previous)) return false;
    }
    return true;
  }

  setStep(step: number): void {
    if (this.isStepReachable(step)) this.enterStep(step);
  }

  /**
   * Shows `step`. Coming (back) to the slot grid asks for availability again rather than showing an
   * old answer; a no-op without a date or while a lookup is already running.
   */
  private enterStep(step: number): void {
    const entered = step !== this.activeStep();
    this.activeStep.set(step);
    if (entered && step === 3) this.busySlotsResource.reload();
  }

  goToNextStep(): void {
    if (this.isStepValid(this.activeStep())) {
      this.enterStep(this.activeStep() + 1);
    }
  }

  goToPrevStep(): void {
    if (this.activeStep() > 1) {
      this.enterStep(this.activeStep() - 1);
    }
  }

  showEarlierDays(): void {
    this.requestedDayPage.set(Math.max(0, this.dayPage() - 1));
  }

  showLaterDays(): void {
    this.requestedDayPage.set(Math.min(this.dayPageCount() - 1, this.dayPage() + 1));
  }

  /** Pages the carousel to the days around `dateStr` (the selected day, when step 3 is shown). */
  showDayPageOf(dateStr: string): void {
    this.requestedDayPage.set(calendar.pageOfDay(this.bookableDays(), dateStr));
  }

  /** Jumps to the next bookable day (a full day's "check the next day"), paging to it. */
  selectNextDay(): void {
    const next = this.nextBookableDay();
    if (!next) return;
    this.selectBookingDate(next);
    this.showDayPageOf(next);
  }

  selectBookingDate(dateStr: string): void {
    this.refreshToday();
    const rules = this.shopRules();
    if (!isWithinBookingWindow(dateStr, this.now(), rules)) {
      this.flash.errorMessage.set(
        `Please pick a date from today up to ${rules.maxAdvanceDays} days ahead.`,
      );
      return;
    }
    if (calendar.isClosedDay(dateStr, rules)) {
      this.flash.errorMessage.set(
        `${closedDaysMessage(rules) ?? 'We are closed that day.'} Please pick another day.`,
      );
      this.bookingModel.update((m) => ({ ...m, bookingDate: '', bookingTime: '' }));
      return;
    }
    // Availability for the previous date says nothing about the newly selected date.
    const busy = dateStr === this.bookingDate() ? this.busySlots() : [];
    const open = openSlotsOn(dateStr, this.now(), rules, this.timeSlots);
    if (open.length === 0) {
      this.flash.errorMessage.set('No bookable times remain on that day. Please pick another day.');
      return;
    }
    this.bookingModel.update((m) => ({
      ...m,
      bookingDate: dateStr,
      bookingTime: open.includes(m.bookingTime)
        ? m.bookingTime
        : (open.find((slot) => !busy.includes(slot)) ?? ''),
    }));
  }

  selectTimeSlot(slot: string): void {
    if (!this.isSlotUnavailable(slot)) {
      this.bookingModel.update((m) => ({ ...m, bookingTime: slot }));
    }
  }

  /** Marks the contact fields touched, so every one of their messages shows. */
  revealContactErrors(): void {
    this.bookingForm.customerName().markAsTouched();
    this.bookingForm.customerEmail().markAsTouched();
    this.bookingForm.customerPhone().markAsTouched();
  }

  // Submit Guest Booking (Client Calendar Interface)
  submitBooking(): void {
    if (this.isSubmitting() || this.unconfirmed()) return;
    // A submit attempt reveals the message of every contact field, touched or not.
    this.revealContactErrors();
    // Time may have moved on while the form was open (tab left idle past the slot, or
    // past midnight): re-read the clock first so the checks below use a fresh selection.
    const chosenTime = this.bookingTime();
    this.refreshToday();
    const model = this.bookingModel();
    const name = model.customerName.trim();
    const email = model.customerEmail.trim();
    const phone = model.customerPhone.trim();
    const errorMessage = this.flash.errorMessage;

    if (!model.bookingDate) {
      // The chosen date is gone (refreshToday() said why) or never picked: back to step 3.
      errorMessage.set(errorMessage() ?? 'Please pick a date and time to secure your slot.');
      this.activeStep.set(3);
      return;
    }

    if (!name || !email || !phone) {
      errorMessage.set('Please fill out all required fields to secure your slot.');
      return;
    }

    // Catch an address the server would reject BEFORE the round trip ("a@b").
    const emailProblem = this.emailError();
    if (emailProblem) {
      errorMessage.set(emailProblem);
      return;
    }

    if (model.bookingTime !== chosenTime || !this.shopOpenSlots().includes(model.bookingTime)) {
      errorMessage.set(
        this.isSlotPast(chosenTime)
          ? 'That time has already passed. Please pick a later slot.'
          : 'That time is outside booking hours. Please pick another slot.',
      );
      this.enterStep(3);
      this.revalidateSelection();
      return;
    }

    if (this.isCheckingSlots() || this.slotsError()) {
      errorMessage.set(
        this.slotsError() ?? 'Still checking availability. Please try again in a moment.',
      );
      return;
    }

    // The slot may have been taken by another guest since the last availability
    // check — refuse the stale slot and refresh the grid instead of submitting
    // blindly (B4).
    if (this.busySlots().includes(model.bookingTime)) {
      errorMessage.set('That time slot was just taken. Please pick another slot.');
      this.activeStep.set(3);
      this.retrySlots();
      return;
    }

    // What the customer is shown and agrees to NOW; the receipt must not re-derive it later.
    const bookedTotal = this.checkoutTotal();

    const payload = {
      customerName: name,
      customerEmail: email,
      customerPhone: phone,
      barberName: model.barberName,
      bookingDate: model.bookingDate,
      bookingTime: model.bookingTime,
      serviceType: model.serviceType,
    };

    // Reuse the key only while the payload is byte-for-byte identical, so an
    // edited booking (different slot, service, or contact details) is treated
    // as a new request rather than replayed against the old one.
    const fingerprint = JSON.stringify(payload);
    if (this.idempotencyKey === null || this.idempotencyFingerprint !== fingerprint) {
      this.idempotencyKey = newIdempotencyKey();
      this.idempotencyFingerprint = fingerprint;
    }

    const emailCode = this.needsBookingEmailCode() ? this.bookingEmailCode().trim() : undefined;
    if (emailCode !== undefined && !BOOKING_EMAIL_CODE.test(emailCode)) {
      errorMessage.set('Enter the 16-character booking code from your email.');
      return;
    }
    this.send({ payload, key: this.idempotencyKey, total: bookedTotal, emailCode });
  }

  /** Sends the booking whose answer was lost again, whatever the wizard shows by now. */
  retryUnconfirmed(): void {
    const attempt = this.unconfirmed();
    if (!attempt || this.isSubmitting()) return;
    let emailCode = attempt.emailCode;
    if (this.needsRetryCode()) {
      emailCode = this.unconfirmedEmailCode().trim();
      if (!BOOKING_EMAIL_CODE.test(emailCode)) {
        this.flash.errorMessage.set('Enter the 16-character booking code from your email.');
        return;
      }
    }
    this.send({ ...attempt, emailCode });
  }

  resendBookingEmailCode(): void {
    if (this.isSubmitting()) return;
    const email = this.needsRetryCode()
      ? this.unconfirmed()?.payload.customerEmail
      : this.needsBookingEmailCode()
        ? this.bookingModel().customerEmail.trim()
        : undefined;
    if (!email) return;

    const epoch = this.sessionEvents.epoch();
    const key = this.idempotencyKey;
    this.isSubmitting.set(true);
    this.flash.errorMessage.set(null);
    this.appointmentsApi
      .resendBookingEmailCode(email)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          if (this.idempotencyKey === key) this.isSubmitting.set(false);
          if (this.sessionEvents.epoch() !== epoch) return;
          this.flash.showSuccess(
            'Check your email for a booking code. If your code is still valid, you can use it.',
          );
        },
        error: (err: unknown) => {
          if (this.idempotencyKey === key) this.isSubmitting.set(false);
          if (this.sessionEvents.epoch() !== epoch) return;
          this.flash.errorMessage.set(
            extractApiError(err, 'Could not request a booking code. Please try again.'),
          );
        },
      });
  }

  private clearUnconfirmed(): void {
    this.unconfirmed.set(null);
    this.needsRetryCode.set(false);
    this.unconfirmedEmailCode.set('');
  }

  private send(attempt: BookingAttempt): void {
    const { payload, key, total, emailCode } = attempt;
    const errorMessage = this.flash.errorMessage;
    const epoch = this.sessionEvents.epoch();
    // Nothing that can throw comes between this and the request: a throw after this point would
    // leave the button disabled for good.
    this.isSubmitting.set(true);
    errorMessage.set(null);

    this.appointmentsApi
      .createAppointment(payload, key, emailCode)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          if (this.sessionEvents.epoch() !== epoch) {
            // Someone signed in or out meanwhile: the receipt is not theirs to see. The form is
            // done with, unless the sign-out has already reset it (and with it the key).
            if (this.idempotencyKey === key) {
              this.resetBookingForm();
              if (this.authState.isLoggedIn()) this.customerStore.loadAppointments();
            }
            return;
          }
          this.isSubmitting.set(false);
          this.lastBookedAppointment.set(created);
          this.lastBookedTotal.set(total);
          this.showReceiptModal.set(true);
          this.resetBookingForm();
          // A signed-in customer's portal list must show the new booking.
          if (this.authState.isLoggedIn()) {
            this.customerStore.loadAppointments();
          }
        },
        error: (err) => {
          if (this.sessionEvents.epoch() !== epoch) {
            if (this.idempotencyKey === key) this.isSubmitting.set(false);
            return;
          }
          // A 409 means this key was already used for a different payload; the
          // next attempt must use a fresh key.
          if (err?.status === 409) {
            this.idempotencyKey = null;
            this.idempotencyFingerprint = null;
          }
          if (err?.status === 428) {
            this.isSubmitting.set(false);
            if (this.unconfirmed()?.key === key) {
              this.needsRetryCode.set(true);
              this.unconfirmedEmailCode.set('');
              errorMessage.set(
                'Check the original booking email for a valid code to confirm your reservation.',
              );
              return;
            }
            this.challengedEmail.set(payload.customerEmail.toLowerCase());
            this.bookingEmailCode.set('');
            errorMessage.set(
              emailCode
                ? 'That booking code did not match or has expired. Check your email and try again.'
                : 'Check your email for the booking code. Your slot has not been reserved yet.',
            );
            return;
          }
          // Verbose error logging only in dev builds to avoid leaking backend
          // error details (validation field names, partial payloads) into the
          // production browser console.
          if (isDevMode()) {
            console.error(
              'CREATE APPT ERROR STATUS:',
              err.status,
              'MESSAGE:',
              err.message,
              'BODY:',
              err.error,
            );
          }
          this.isSubmitting.set(false);
          if (NO_ANSWER_STATUSES.includes(err?.status)) {
            // The wizard's own notice says so and offers the retry.
            this.unconfirmed.set(attempt);
            return;
          }
          errorMessage.set(extractApiError(err, 'Failed to submit booking request.'));
          // A refusal (400, 409) is most often a slot taken since the last check: ask again, or
          // the grid keeps offering it and every retry fails the same way.
          if (err?.status === 400 || err?.status === 409) {
            // Refused, so the first attempt did not make the booking either.
            if (this.unconfirmed()?.key === key) this.clearUnconfirmed();
            this.refusedSlot.set({
              barberName: payload.barberName,
              date: payload.bookingDate,
              time: payload.bookingTime,
            });
            this.retrySlots();
          }
        },
      });
  }

  /** Back to step 1 with an empty selection (the signed-in customer's contact stays). */
  resetBookingForm(): void {
    this.challengedEmail.set(null);
    this.bookingEmailCode.set('');
    const defaultService = this.services()[0]?.name ?? '';
    // An empty date also drops any availability lookup in flight.
    this.bookingModel.set({
      ...this.sessionContact,
      barberName: NO_PREFERENCE_LABEL,
      bookingDate: '',
      bookingTime: '',
      serviceType: defaultService,
    });
    this.selectedCategory.set('all');
    this.serviceSearchQuery.set('');
    this.activeStep.set(1);
    // A fresh booking must not open step 4 with "required" errors from the last one.
    this.bookingForm().reset();
    this.isSubmitting.set(false);
    this.clearUnconfirmed();
    this.idempotencyKey = null;
    this.idempotencyFingerprint = null;
  }

  /**
   * Pre-fills the contact fields for a signed-in customer booking from the portal:
   * the email from the session principal (customers sign in with their email) and
   * name/phone from their most recent booking when one is loaded. Only EMPTY fields
   * are filled, so anything the customer typed or edited is never overwritten; all
   * three stay editable. No new backend endpoint is involved.
   */
  prefillFromSession(): void {
    const username = this.authState.username();
    const latest = this.customerStore.appointments()[0];
    this.sessionContact = {
      customerName: latest?.customerName ?? '',
      customerEmail: username.includes('@') ? username : (latest?.customerEmail ?? ''),
      customerPhone: latest?.customerPhone ?? '',
    };
    const contact = this.sessionContact;
    this.bookingModel.update((m) => ({
      ...m,
      customerName: m.customerName || contact.customerName,
      customerEmail: m.customerEmail || contact.customerEmail,
      customerPhone: m.customerPhone || contact.customerPhone,
    }));
  }
}
