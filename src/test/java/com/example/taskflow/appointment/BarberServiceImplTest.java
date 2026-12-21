package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.example.taskflow.appointment.internal.BarberRepository;
import com.example.taskflow.appointment.internal.BarberScheduleRepository;
import com.example.taskflow.appointment.internal.BarberTimeOffRepository;
import com.example.taskflow.core.ConflictException;
import com.example.taskflow.core.ResourceNotFoundException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

@ExtendWith(MockitoExtension.class)
class BarberServiceImplTest {

    @Mock
    private BarberRepository barberRepository;

    @Mock
    private BarberScheduleRepository scheduleRepository;

    @Mock
    private BarberTimeOffRepository timeOffRepository;

    @Mock
    private BarberBookings bookings;

    @Mock
    private ApplicationEventPublisher eventPublisher;

    private BarberServiceImpl barberService;
    private final List<Object> events = new ArrayList<>();

    @BeforeEach
    void setUp() {
        barberService = new BarberServiceImpl(
                barberRepository,
                scheduleRepository,
                timeOffRepository,
                bookings,
                eventPublisher,
                BarberProperties.defaults());
        lenient()
                .doAnswer(inv -> events.add(inv.getArgument(0)))
                .when(eventPublisher)
                .publishEvent(any(Object.class));
    }

    private <T> List<T> eventsOfType(Class<T> type) {
        return events.stream().filter(type::isInstance).map(type::cast).toList();
    }

    @Test
    void openingHoursAreTheWeekdaysAnyoneWorksWithHhMmTimes() {
        when(scheduleRepository.findWeekdayHours())
                .thenReturn(List.of(
                        weekday(1, LocalTime.of(9, 0), LocalTime.of(17, 30)),
                        weekday(6, LocalTime.of(10, 0), LocalTime.of(16, 0))));

        assertEquals(
                List.of(new OpeningHoursResponse(1, "09:00", "17:30"), new OpeningHoursResponse(6, "10:00", "16:00")),
                barberService.getOpeningHours());
    }

    private static BarberScheduleRepository.WeekdayHours weekday(int day, LocalTime opens, LocalTime closes) {
        return new BarberScheduleRepository.WeekdayHours() {
            @Override
            public Integer getDayOfWeek() {
                return day;
            }

            @Override
            public LocalTime getOpens() {
                return opens;
            }

            @Override
            public LocalTime getCloses() {
                return closes;
            }
        };
    }

    @Test
    void getPublicBarbers_shouldReturnOnlyPublicFields() {
        PublicBarberResponse projected = new PublicBarberResponse(1L, "Alex");
        when(barberRepository.findAllPublicProjectedBy()).thenReturn(List.of(projected));

        List<PublicBarberResponse> result = barberService.getPublicBarbers();

        assertEquals(List.of(projected), result);
    }

    @Test
    void getAllBarbers_shouldReturnList() {
        BarberResponse projected = new BarberResponse(1L, "Alex", "alex@test.com", "555-1234");
        when(barberRepository.findAllProjectedBy()).thenReturn(List.of(projected));

        List<BarberResponse> result = barberService.getAllBarbers();

        assertEquals(1, result.size());
        assertEquals("Alex", result.get(0).name());
    }

    @Test
    void createBarber_shouldPersistAndReturn() {
        BarberRequest request = new BarberRequest("Alex", "alex@test.com", "555-1234");
        Barber saved = new Barber();
        saved.setId(1L);
        saved.setName("Alex");
        saved.setEmail("alex@test.com");
        saved.setPhone("555-1234");
        when(barberRepository.save(any(Barber.class))).thenReturn(saved);

        BarberResponse result = barberService.createBarber(request);

        assertEquals("Alex", result.name());
        // A new barber can serve every date, so the whole availability cache is
        // invalidated after commit via the all-barbers event.
        assertTrue(eventsOfType(AvailabilityChangedEvent.class).get(0).affectsAllBarbers());
    }

    @Test
    void createBarber_refusesTheNoPreferenceSentinelAsAName() {
        for (String name : List.of(BarberService.NO_PREFERENCE, "  no preference (first available) ")) {
            IllegalArgumentException ex = assertThrows(
                    IllegalArgumentException.class,
                    () -> barberService.createBarber(new BarberRequest(name, null, null)));
            assertTrue(ex.getMessage().contains("reserved"), ex.getMessage());
        }
        verifyNoInteractions(barberRepository);
    }

    /** BKG-6b: a new barber must come with a schedule, otherwise nobody can ever book them. */
    @Test
    @SuppressWarnings("unchecked")
    void createBarber_createsTheDefaultMondayToSaturdayShift() {
        Barber saved = new Barber();
        saved.setId(5L);
        saved.setName("Newbie");
        when(barberRepository.save(any(Barber.class))).thenReturn(saved);

        barberService.createBarber(new BarberRequest("Newbie", null, null));

        ArgumentCaptor<List<BarberSchedule>> captor = ArgumentCaptor.forClass(List.class);
        verify(scheduleRepository).saveAll(captor.capture());
        List<BarberSchedule> schedules = captor.getValue();
        assertEquals(6, schedules.size());
        assertEquals(
                List.of(1, 2, 3, 4, 5, 6),
                schedules.stream().map(BarberSchedule::getDayOfWeek).toList());
        schedules.forEach(schedule -> {
            assertEquals(LocalTime.of(9, 0), schedule.getStartTime());
            assertEquals(LocalTime.of(17, 0), schedule.getEndTime());
            assertSame(saved, schedule.getBarber());
        });
    }

    @Test
    @SuppressWarnings("unchecked")
    void createBarber_defaultShiftIsConfigurable() {
        BarberServiceImpl custom = new BarberServiceImpl(
                barberRepository,
                scheduleRepository,
                timeOffRepository,
                bookings,
                eventPublisher,
                new BarberProperties("10:00", "15:30", List.of(2, 4)));
        Barber saved = new Barber();
        saved.setId(5L);
        saved.setName("Part timer");
        when(barberRepository.save(any(Barber.class))).thenReturn(saved);

        custom.createBarber(new BarberRequest("Part timer", null, null));

        ArgumentCaptor<List<BarberSchedule>> captor = ArgumentCaptor.forClass(List.class);
        verify(scheduleRepository).saveAll(captor.capture());
        assertEquals(
                List.of(2, 4),
                captor.getValue().stream().map(BarberSchedule::getDayOfWeek).toList());
        assertEquals(LocalTime.of(10, 0), captor.getValue().get(0).getStartTime());
        assertEquals(LocalTime.of(15, 30), captor.getValue().get(0).getEndTime());
    }

    @Test
    void getTimeOff_shouldReturnList() {
        BarberTimeOff timeOff = new BarberTimeOff();
        timeOff.setId(1L);
        timeOff.setStartDate(LocalDate.of(2026, 7, 22));
        timeOff.setEndDate(LocalDate.of(2026, 7, 23));
        when(barberRepository.existsById(1L)).thenReturn(true);
        when(timeOffRepository.findByBarberId(1L)).thenReturn(List.of(timeOff));

        List<BarberTimeOffResponse> result = barberService.getTimeOff(1L);

        assertEquals(1, result.size());
        assertEquals(LocalDate.of(2026, 7, 22), result.get(0).startDate());
    }

    @Test
    void getTimeOff_shouldThrowWhenBarberNotFound() {
        when(barberRepository.existsById(99L)).thenReturn(false);

        assertThrows(ResourceNotFoundException.class, () -> barberService.getTimeOff(99L));
        verifyNoInteractions(timeOffRepository);
    }

    @Test
    void addTimeOff_shouldCreateAndReturn() {
        Barber barber = new Barber();
        barber.setId(1L);
        barber.setName("Alex the Barber");
        when(barberRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(barber));

        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 22), LocalDate.of(2026, 7, 23), "Vacation", null);
        BarberTimeOff saved = new BarberTimeOff();
        saved.setId(1L);
        saved.setStartDate(LocalDate.of(2026, 7, 22));
        saved.setEndDate(LocalDate.of(2026, 7, 23));
        saved.setReason("Vacation");
        when(timeOffRepository.save(any(BarberTimeOff.class))).thenReturn(saved);

        BarberTimeOffResponse result = barberService.addTimeOff(1L, request);

        assertNotNull(result);
        assertEquals(LocalDate.of(2026, 7, 22), result.startDate());
        // The full inclusive range is published; the AFTER_COMMIT listener evicts
        // both the concrete and the First-Available aggregate key per date.
        AvailabilityChangedEvent event =
                eventsOfType(AvailabilityChangedEvent.class).get(0);
        assertFalse(event.affectsAllBarbers());
        assertEquals("Alex the Barber", event.barberName());
        assertEquals(LocalDate.of(2026, 7, 22), event.startDate());
        assertEquals(LocalDate.of(2026, 7, 23), event.endDate());
    }

    @Test
    void addTimeOff_shouldThrowWhenBarberNotFound() {
        when(barberRepository.findByIdForUpdate(99L)).thenReturn(Optional.empty());

        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 22), LocalDate.of(2026, 7, 23), "Vacation", null);

        assertThrows(ResourceNotFoundException.class, () -> barberService.addTimeOff(99L, request));
    }

    @Test
    void addTimeOff_shouldThrowWhenDateRangeInvalid() {
        Barber barber = new Barber();
        barber.setId(1L);
        when(barberRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(barber));

        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 25), LocalDate.of(2026, 7, 22), "Bad range", null);

        assertThrows(IllegalArgumentException.class, () -> barberService.addTimeOff(1L, request));
    }

    // ── BKG-6a: time off cancels the bookings it makes impossible ─────────────
    // Which bookings are affected is the appointment side's answer (BarberBookings, see
    // AppointmentBarberBookingsTest); cancelling them is its job too (BarberUnavailabilityListenerTest).

    private static BarberBookings.BookedSlot slot(long id, LocalDate date, String start) {
        LocalTime time = LocalTime.parse(start);
        return new BarberBookings.BookedSlot(id, 0L, date, time, time.plusMinutes(30));
    }

    private Barber alex() {
        Barber barber = new Barber();
        barber.setId(1L);
        barber.setName("Alex the Barber");
        // findById serves the preview, findByIdForUpdate the save; not every test does both.
        lenient().when(barberRepository.findById(1L)).thenReturn(Optional.of(barber));
        lenient().when(barberRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(barber));
        return barber;
    }

    @Test
    void addTimeOff_handsTheAffectedBookingsToTheAppointmentSideForCancellation() {
        alex();
        when(timeOffRepository.save(any(BarberTimeOff.class))).thenAnswer(inv -> inv.getArgument(0));
        when(bookings.upcoming("Alex the Barber", LocalDate.of(2026, 7, 21), LocalDate.of(2026, 7, 22)))
                .thenReturn(List.of(
                        slot(10, LocalDate.of(2026, 7, 21), "10:00"), slot(11, LocalDate.of(2026, 7, 22), "14:00")));

        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 21), LocalDate.of(2026, 7, 22), "Vacation", null);
        SchedulePreviewResponse preview = barberService.previewTimeOff(1L, request);
        assertEquals(2, preview.conflictCount());
        assertTrue(events.isEmpty(), "a preview publishes nothing");
        barberService.addTimeOff(
                1L,
                new BarberTimeOffRequest(
                        request.startDate(), request.endDate(), request.reason(), preview.conflictsRevision()));

        assertEquals(
                List.of(new BarberUnavailableEvent(List.of(10L, 11L))), eventsOfType(BarberUnavailableEvent.class));
        // caches are evicted for the whole range
        assertEquals(1, eventsOfType(AvailabilityChangedEvent.class).size());
    }

    @Test
    void addTimeOff_refusesAffectedBookingsThatWereNotConfirmed() {
        alex();
        when(bookings.upcoming(any(), any(), any())).thenReturn(List.of(slot(10, LocalDate.of(2026, 7, 21), "10:00")));

        assertThrows(
                ConflictException.class,
                () -> barberService.addTimeOff(
                        1L,
                        new BarberTimeOffRequest(
                                LocalDate.of(2026, 7, 21), LocalDate.of(2026, 7, 22), "Vacation", null)));
        assertThrows(
                ConflictException.class,
                () -> barberService.addTimeOff(
                        1L,
                        new BarberTimeOffRequest(
                                LocalDate.of(2026, 7, 21), LocalDate.of(2026, 7, 22), "Vacation", "stale")));
        verify(timeOffRepository, never()).save(any());
        assertTrue(events.isEmpty());
    }

    @Test
    void addTimeOff_withoutAffectedBookingsCancelsNothing() {
        alex();
        when(timeOffRepository.save(any(BarberTimeOff.class))).thenAnswer(inv -> inv.getArgument(0));
        when(bookings.upcoming(any(), any(), any())).thenReturn(List.of());

        barberService.addTimeOff(
                1L, new BarberTimeOffRequest(LocalDate.of(2026, 7, 1), LocalDate.of(2026, 7, 3), "Backfilled", null));

        assertTrue(eventsOfType(BarberUnavailableEvent.class).isEmpty());
    }
}
