package com.example.taskflow.appointment;

import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;

/**
 * The bookings a change to a barber's availability affects, as the barber side sees them. The
 * barber code (time off, weekly hours) reads them through this port instead of the appointment
 * entity and repository, and hands the cancellation back as a {@link BarberUnavailableEvent}; the
 * appointment side implements both ({@link AppointmentBarberBookings},
 * {@link BarberUnavailabilityListener}). This is the inversion ADR-022 names as the prerequisite
 * for a separate barber module.
 */
interface BarberBookings {

    /**
     * The barber's PENDING/APPROVED bookings dated {@code from}..{@code to} (inclusive) that start
     * after now, in date and time order. Dates before today are skipped without a query.
     */
    List<BookedSlot> upcoming(String barberName, LocalDate from, LocalDate to);

    /** One booking, without customer data: what the conflict checks and their revision need. */
    record BookedSlot(Long id, Long version, LocalDate date, LocalTime start, LocalTime end) {}
}
