package com.example.taskflow.barber;

import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;

/**
 * The bookings a change to a barber's availability affects, as the barber side sees them. The
 * barber code (time off, weekly hours) reads them through this port instead of the appointment
 * entity and repository, and hands the cancellation back as a {@link BarberUnavailableEvent}; the
 * appointment module implements both ({@code AppointmentBarberBookings},
 * {@code BarberUnavailabilityListener}), so this module never depends on it (ADR-022 Follow-ups 4-5).
 */
public interface BarberBookings {

    /**
     * The barber's PENDING/APPROVED bookings dated {@code from}..{@code to} (inclusive) that start
     * after now, in date and time order. Dates before today are skipped without a query.
     */
    List<BookedSlot> upcoming(String barberName, LocalDate from, LocalDate to);

    /** One booking, without customer data: what the conflict checks and their revision need. */
    record BookedSlot(Long id, Long version, LocalDate date, LocalTime start, LocalTime end) {}
}
