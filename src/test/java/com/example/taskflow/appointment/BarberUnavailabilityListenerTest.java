package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.appointment.stream.AppointmentAdminEvent;
import com.example.taskflow.barber.BarberUnavailableEvent;
import io.micrometer.tracing.Tracer;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/** BKG-6a: time off and new weekly hours cancel the bookings they make impossible, and say so. */
class BarberUnavailabilityListenerTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-07-20T08:00:00Z"), ZoneOffset.UTC);

    private final AppointmentRepository repository = mock(AppointmentRepository.class);
    private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);
    private final List<Object> events = new ArrayList<>();
    private final BarberUnavailabilityListener listener = new BarberUnavailabilityListener(
            repository, new AppointmentChangePublisher(publisher, mock(Tracer.class), CLOCK));

    @BeforeEach
    void captureEvents() {
        doAnswer(inv -> events.add(inv.getArgument(0))).when(publisher).publishEvent(any(Object.class));
    }

    private <T> List<T> eventsOfType(Class<T> type) {
        return events.stream().filter(type::isInstance).map(type::cast).toList();
    }

    private static Appointment booking(long id, AppointmentStatus status) {
        Appointment appointment = new Appointment(
                "Cust " + id, "c" + id + "@test.com", "1", "Alex", LocalDate.of(2026, 7, 21), "10:00", "Haircut");
        appointment.setId(id);
        appointment.setStatus(status);
        return appointment;
    }

    @Test
    void cancelsTheBookingsInTheGivenOrderAndNotifiesCustomersAndDashboards() {
        Appointment pending = booking(10, AppointmentStatus.PENDING);
        Appointment approved = booking(11, AppointmentStatus.APPROVED);
        when(repository.findAllById(List.of(11L, 10L))).thenReturn(List.of(pending, approved));

        listener.onBarberUnavailable(new BarberUnavailableEvent(List.of(11L, 10L)));

        assertEquals(AppointmentStatus.CANCELLED, pending.getStatusEnum());
        assertEquals(AppointmentStatus.CANCELLED, approved.getStatusEnum());
        verify(repository, times(1)).flush();
        List<AppointmentCancelledEvent> cancelled = eventsOfType(AppointmentCancelledEvent.class);
        assertEquals(
                List.of(11L, 10L),
                cancelled.stream().map(e -> e.appointment().id()).toList());
        assertTrue(cancelled.stream()
                .allMatch(e -> e.cancelledBy() == AppointmentCancelledEvent.CancelledBy.BARBER_UNAVAILABLE));
        assertEquals(1, eventsOfType(AppointmentStatsChangedEvent.class).size());
        assertEquals(2, eventsOfType(AppointmentAdminEvent.class).size());
    }

    @Test
    void nothingToCancelTouchesNothing() {
        listener.onBarberUnavailable(new BarberUnavailableEvent(List.of()));

        verifyNoInteractions(repository);
        assertTrue(events.isEmpty());
    }

    @Test
    void aMissingBookingFailsTheWholeChange() {
        when(repository.findAllById(List.of(10L, 11L))).thenReturn(List.of(booking(10, AppointmentStatus.PENDING)));

        assertThrows(
                IllegalStateException.class,
                () -> listener.onBarberUnavailable(new BarberUnavailableEvent(List.of(10L, 11L))));
        verify(repository, never()).flush();
        assertTrue(events.isEmpty());
    }
}
