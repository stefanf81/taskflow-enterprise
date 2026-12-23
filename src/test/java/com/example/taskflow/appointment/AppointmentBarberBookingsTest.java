package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.barber.BarberBookings;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

/** What the barber code is told about a barber's bookings (time off, weekly hours). */
class AppointmentBarberBookingsTest {

    /** Monday 2026-07-20, 08:00 shop time. */
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-07-20T08:00:00Z"), ZoneOffset.UTC);

    private final AppointmentRepository repository = mock(AppointmentRepository.class);
    private final AppointmentBarberBookings bookings = new AppointmentBarberBookings(repository, CLOCK);

    private static Appointment booking(long id, LocalDate date, String time) {
        Appointment appointment =
                new Appointment("Cust " + id, "c" + id + "@test.com", "1", "Alex", date, time, "Haircut");
        appointment.setId(id);
        appointment.setStatus(AppointmentStatus.APPROVED);
        appointment.setBookingSlot(date, time, LocalTime.parse(time).plusMinutes(30));
        return appointment;
    }

    @Test
    void startsTodayAndSkipsWhatHasAlreadyStarted() {
        Appointment earlierToday = booking(10, LocalDate.of(2026, 7, 20), "07:00");
        Appointment laterToday = booking(11, LocalDate.of(2026, 7, 20), "09:00");
        Appointment nextWeek = booking(12, LocalDate.of(2026, 7, 27), "16:30");
        // The range starts last week: only [today, end] is queried.
        when(repository.findActiveForBarberInRange("Alex", LocalDate.of(2026, 7, 20), LocalDate.of(2026, 7, 31)))
                .thenReturn(List.of(earlierToday, laterToday, nextWeek));

        assertEquals(
                List.of(
                        new BarberBookings.BookedSlot(
                                11L, null, LocalDate.of(2026, 7, 20), LocalTime.of(9, 0), LocalTime.of(9, 30)),
                        new BarberBookings.BookedSlot(
                                12L, null, LocalDate.of(2026, 7, 27), LocalTime.of(16, 30), LocalTime.of(17, 0))),
                bookings.upcoming("Alex", LocalDate.of(2026, 7, 13), LocalDate.of(2026, 7, 31)));
    }

    @Test
    void aRangeEntirelyInThePastRunsNoQuery() {
        assertTrue(bookings.upcoming("Alex", LocalDate.of(2026, 7, 1), LocalDate.of(2026, 7, 3))
                .isEmpty());
        verify(repository, never()).findActiveForBarberInRange(any(), any(), any());
    }
}
