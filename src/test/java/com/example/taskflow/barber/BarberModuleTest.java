package com.example.taskflow.barber;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.modulith.test.ApplicationModuleTest;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

/**
 * Boots the barber module on its own (plus the shared {@code core} module). The bookings it affects
 * come from the appointment module through {@link BarberBookings}, which is mocked here: the module
 * starts and works without the appointment module, and says which bookings to cancel through
 * {@link BarberUnavailableEvent}.
 */
@ApplicationModuleTest
@RecordApplicationEvents
@TestPropertySource(properties = {"app.rate-limit.enabled=false", "app.schedulers.enabled=false"})
class BarberModuleTest {

    @Autowired
    private BarberService barberService;

    @Autowired
    private BarberScheduleService scheduleService;

    @Autowired
    private BarberDirectory directory;

    @Autowired
    private ApplicationEvents events;

    @MockitoBean
    private BarberBookings bookings;

    @Test
    void createsABarberWithTheDefaultShiftWithoutAnyOtherModule() {
        String name = "Module Test Barber " + UUID.randomUUID();

        BarberResponse created = barberService.createBarber(new BarberRequest(name, null, null));

        assertTrue(barberService.getAllBarbers().stream().anyMatch(b -> name.equals(b.name())));
        assertEquals(created.id(), directory.findByName(name).orElseThrow().getId());
        assertEquals(
                List.of(1, 2, 3, 4, 5, 6),
                scheduleService.get(created.id()).days().stream()
                        .map(ScheduleDay::dayOfWeek)
                        .toList());
        assertEquals(1, events.stream(BarberRosterChangedEvent.class).count());
    }

    @Test
    void timeOffHandsTheAffectedBookingsToTheAppointmentSide() {
        String name = "Module Time Off Barber " + UUID.randomUUID();
        Long id =
                barberService.createBarber(new BarberRequest(name, null, null)).id();
        LocalDate day = LocalDate.now().plusDays(10);
        when(bookings.upcoming(eq(name), any(), any()))
                .thenReturn(List.of(
                        new BarberBookings.BookedSlot(42L, 0L, day, LocalTime.of(10, 0), LocalTime.of(10, 30))));

        BarberTimeOffRequest request = new BarberTimeOffRequest(day, day, "Module test", null);
        SchedulePreviewResponse preview = barberService.previewTimeOff(id, request);
        barberService.addTimeOff(id, new BarberTimeOffRequest(day, day, "Module test", preview.conflictsRevision()));

        assertEquals(1, preview.conflictCount());
        assertEquals(
                List.of(new BarberUnavailableEvent(List.of(42L))),
                events.stream(BarberUnavailableEvent.class).toList());
        assertEquals(1, barberService.getTimeOff(id).size());
    }
}
