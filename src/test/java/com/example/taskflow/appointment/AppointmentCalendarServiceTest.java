package com.example.taskflow.appointment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The exported instants: bookings are shop wall-clock times, a calendar file holds UTC. */
class AppointmentCalendarServiceTest {

    @ParameterizedTest
    @CsvSource({
        // The shop is in New York: UTC-5 in winter, UTC-4 in summer.
        "2031-01-15, 20310115T150000Z, 20310115T163000Z",
        "2031-07-15, 20310715T140000Z, 20310715T153000Z",
    })
    void startAndEndAreTheShopsWallClockTimesInUtc(LocalDate date, String start, String end) {
        Appointment booking =
                new Appointment("Jane", "jane@example.com", "555", "Marco", date, "10:00", "Signature Cut");
        booking.setPublicId("abc-1");
        booking.setBookingSlot(date, "10:00", LocalTime.of(11, 30));
        AppointmentRepository repository = mock(AppointmentRepository.class);
        when(repository.findByPublicId("abc-1")).thenReturn(booking);
        Clock clock = Clock.fixed(Instant.parse("2030-12-01T08:00:00Z"), ZoneId.of("America/New_York"));

        String ics = new AppointmentCalendarService(new AppointmentOwnership(repository), clock)
                .export("abc-1", "jane@example.com")
                .content();

        assertThat(ics)
                .contains("DTSTAMP:20301201T080000Z\r\n")
                .contains("DTSTART:" + start + "\r\n")
                .contains("DTEND:" + end + "\r\n");
    }
}
