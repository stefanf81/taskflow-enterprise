import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { PostBookingActionsComponent } from './post-booking-actions';
import { FlashMessages } from '../../../core/ui/flash-messages';

describe('PostBookingActionsComponent', () => {
  let fixture: ComponentFixture<PostBookingActionsComponent>;
  let component: PostBookingActionsComponent;
  let httpMock: HttpTestingController;
  let flash: FlashMessages;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [PostBookingActionsComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    fixture = TestBed.createComponent(PostBookingActionsComponent);
    component = fixture.componentInstance;
    httpMock = TestBed.inject(HttpTestingController);
    flash = TestBed.inject(FlashMessages);
    fixture.detectChanges();

    // ReviewStore's ratings resource fires eagerly; drain it.
    httpMock
      .match((req) => req.url.includes('/api/v1/reviews/public/barber-ratings'))
      .forEach((req) => req.flush([]));
  });

  afterEach(() => httpMock.verify());

  it.each(['', 'not-an-email'])(
    'explains invalid cancellation input (%s) without a request',
    (email) => {
      component.cancelModel.set({ publicId: 'code', email });
      component.onCancel();
      expect(flash.errorMessage()).toBe('Enter your Booking Code and a valid booking email.');
      httpMock.expectNone((req) => req.url.includes('/appointments/public/cancel/'));
      expect(component['cancelForm'].email().touched()).toBe(true);
    },
  );

  it.each([0, 6])('explains an invalid review rating (%s) without a request', (rating) => {
    component.reviewModel.set({ publicId: 'code', email: 'a@x.com', rating, comment: '' });
    component.onReview();
    expect(flash.errorMessage()).toContain('a rating from 1 to 5');
    httpMock.expectNone((req) => req.url.includes('/reviews/public/'));
    expect(component['reviewForm'].rating().touched()).toBe(true);
  });

  it('never defaults sensitive native forms to GET and prevents native submission', () => {
    const forms = (fixture.nativeElement as HTMLElement).querySelectorAll('form');
    expect(forms).toHaveLength(3);
    for (const form of forms) {
      expect(form.method).toBe('post');
      const event = new Event('submit', { bubbles: true, cancelable: true });
      form.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    httpMock.expectNone((req) => req.url.includes('/appointments/public/cancel/'));
    httpMock.expectNone((req) => req.url.includes('/appointments/public/reschedule/'));
    httpMock.expectNone((req) => req.url.includes('/reviews/public/'));
  });

  describe('guest reschedule', () => {
    const moved = {
      id: 7,
      publicId: 'abc-1',
      customerName: 'Jane',
      customerEmail: 'jane@example.com',
      customerPhone: '555',
      barberName: 'Alex',
      bookingDate: '2030-05-16',
      bookingTime: '10:00',
      serviceType: 'Classic Haircut',
      status: 'PENDING',
      createdAt: '2030-05-01T00:00:00',
      updatedAt: '2030-05-02T00:00:00',
    };
    /** Opens the picker; returns its request for the booking's availability. */
    const openPicker = () => {
      component.rescheduleModel.set({ publicId: '  ABC-1 ', email: 'jane@example.com' });
      component.onChooseNewTime();
      fixture.detectChanges();
      // The picker reads the shop's days and hours, and what this booking can move to.
      httpMock
        .match((req) => req.url.includes('/api/v1/appointments/public/shop'))
        .forEach((req) => req.flush(null, { status: 503, statusText: 'x' }));
      return httpMock.expectOne('/api/v1/appointments/public/reschedule/abc-1/availability');
    };
    const picker = () =>
      (fixture.nativeElement as HTMLElement).querySelector('app-reschedule-picker');

    it("checks the booking's own availability with its code and email", () => {
      const availability = openPicker();
      expect(availability.request.method).toBe('POST');
      expect(availability.request.body).toEqual({
        email: 'jane@example.com',
        bookingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      availability.flush([]);
    });

    it('explains in the picker when the code and email do not match a booking', async () => {
      openPicker().flush(
        { message: 'Appointment not found or unauthorized.' },
        { status: 404, statusText: 'Not Found' },
      );
      await fixture.whenStable();
      fixture.detectChanges();

      expect(picker()?.querySelector('[role="alert"]')?.textContent).toContain(
        'Appointment not found or unauthorized.',
      );
    });

    it('closes the picker when the code is edited, so it never moves another booking', () => {
      openPicker().flush([]);
      component.rescheduleModel.set({ publicId: 'other-2', email: 'jane@example.com' });
      fixture.detectChanges();

      expect(picker()).toBeNull();
      component.onReschedule({ bookingDate: '2030-05-16', bookingTime: '10:00' });
      httpMock.expectNone((req) => req.url.includes('/appointments/public/reschedule/'));
    });

    it('asks for the code and email before offering new times', () => {
      component.onChooseNewTime();
      fixture.detectChanges();

      expect(flash.errorMessage()).toBe('Enter your Booking Code and the email you booked with.');
      expect(fixture.nativeElement.querySelector('app-reschedule-picker')).toBeNull();
    });

    it('moves the booking after verifying the code and email', () => {
      openPicker().flush([]);
      expect(picker()).not.toBeNull();

      component.onReschedule({ bookingDate: '2030-05-16', bookingTime: '10:00' });
      const req = httpMock.expectOne('/api/v1/appointments/public/reschedule/abc-1');
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({
        email: 'jane@example.com',
        bookingDate: '2030-05-16',
        bookingTime: '10:00',
      });
      req.flush(moved);
      fixture.detectChanges();

      expect(flash.successMessage()).toContain('Booking moved to May 16, 2030 at 10:00 AM');
      expect(component.rescheduleModel().publicId).toBe('');
      expect(fixture.nativeElement.querySelector('app-reschedule-picker')).toBeNull();
    });

    it('keeps the picker open and explains a refused move', () => {
      openPicker().flush([]);
      component.onReschedule({ bookingDate: '2030-05-16', bookingTime: '10:00' });
      httpMock
        .expectOne('/api/v1/appointments/public/reschedule/abc-1')
        .flush(
          { message: 'The selected slot is already booked or unavailable.' },
          { status: 409, statusText: 'Conflict' },
        );
      fixture.detectChanges();

      expect(flash.errorMessage()).toBe('The selected slot is already booked or unavailable.');
      expect(fixture.nativeElement.querySelector('app-reschedule-picker')).not.toBeNull();
      // ...and the picker asks again, so the slot just taken is no longer offered.
      TestBed.tick();
      httpMock
        .expectOne('/api/v1/appointments/public/reschedule/abc-1/availability')
        .flush(['10:00']);
    });
  });

  it('cancels a reservation after verifying the booking code and email', () => {
    component.cancelModel.set({ publicId: 'test-id', email: 'test@example.com' });
    component.onCancel();

    const req = httpMock.expectOne('/api/v1/appointments/public/cancel/test-id');
    expect(req.request.method).toBe('PUT');
    req.flush(null);

    expect(flash.successMessage()).toBe(
      'Reservation successfully cancelled. Your time slot has been released.',
    );
    expect(component.cancelModel().publicId).toBe('');
  });

  it('lower-cases and trims a typed booking code before cancelling (codes are lowercase UUIDs)', () => {
    component.cancelModel.set({ publicId: '  ABCD-1234-EF  ', email: 'test@example.com' });
    component.onCancel();

    const req = httpMock.expectOne('/api/v1/appointments/public/cancel/abcd-1234-ef');
    req.flush(null);
  });

  it('lower-cases a typed booking code before reviewing', () => {
    component.reviewModel.set({
      publicId: 'ABCD-1234-EF',
      email: 'john@example.com',
      rating: 4,
      comment: '',
    });
    component.onReview();

    const req = httpMock.expectOne('/api/v1/reviews/public/abcd-1234-ef');
    req.flush(null);
  });

  it('surfaces a cancellation verification failure', () => {
    component.cancelModel.set({ publicId: 'bad-id', email: 'test@example.com' });
    component.onCancel();

    httpMock
      .expectOne('/api/v1/appointments/public/cancel/bad-id')
      .error(new ProgressEvent('error'), { status: 404, statusText: 'Not Found' });

    expect(flash.errorMessage()).toBe(
      'Verification failed. Please check your Booking Code and Email.',
    );
  });

  it('submits a review with the entered rating and comment', () => {
    component.reviewModel.set({
      publicId: 'test-id',
      email: 'john@example.com',
      rating: 4,
      comment: 'Great!',
    });
    component.onReview();

    const req = httpMock.expectOne('/api/v1/reviews/public/test-id');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      rating: 4,
      comment: 'Great!',
      customerEmail: 'john@example.com',
    });
    req.flush(null);

    expect(flash.successMessage()).toBe('Thank you for your review! We appreciate your feedback.');
    expect(component.reviewModel().rating).toBe(5);
  });

  it('surfaces a review submission failure', () => {
    component.reviewModel.set({
      publicId: 'bad-id',
      email: 'john@example.com',
      rating: 5,
      comment: '',
    });
    component.onReview();

    httpMock
      .expectOne('/api/v1/reviews/public/bad-id')
      .error(new ProgressEvent('error'), { status: 400, statusText: 'Bad Request' });

    expect(flash.errorMessage()).toBe(
      'Failed to submit review. Ensure the code is correct and the appointment is completed.',
    );
  });

  it('keeps each form busy only for its own request, never the booking wizard', () => {
    const button = (label: string): HTMLButtonElement =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      )!;

    component.reviewModel.set({ publicId: 'r-id', email: 'r@example.com', rating: 5, comment: '' });
    component.onReview();
    fixture.detectChanges();
    expect(button('Submitting...').disabled).toBe(true);
    expect(button('Cancel Reservation').disabled).toBe(false);

    component.cancelModel.set({ publicId: 'c-id', email: 'c@example.com' });
    component.onCancel();
    httpMock.expectOne('/api/v1/appointments/public/cancel/c-id').flush(null);
    fixture.detectChanges();
    // The finished cancel must not re-enable the review that is still in flight.
    expect(button('Submitting...').disabled).toBe(true);

    httpMock.expectOne('/api/v1/reviews/public/r-id').flush(null);
    fixture.detectChanges();
    expect(button('Submit Review').disabled).toBe(false);
    // A successful review reloads the public ratings.
    httpMock
      .match((req) => req.url.includes('/api/v1/reviews/public/barber-ratings'))
      .forEach((req) => req.flush([]));
  });
});
