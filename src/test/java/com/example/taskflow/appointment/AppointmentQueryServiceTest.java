package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import com.example.taskflow.core.ResourceNotFoundException;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.SliceImpl;
import org.springframework.data.jpa.domain.Specification;

/** {@link AppointmentQueryService}: the admin dashboard listing, single lookup and response mapping. */
class AppointmentQueryServiceTest extends AppointmentServiceTestSupport {

    @Test
    void testGetAllAppointments_NoFilters() {
        when(appointmentRepository.findPageWithoutCount(any(Pageable.class)))
                .thenReturn(new SliceImpl<>(List.of(appointment(1, AppointmentStatus.PENDING, TOMORROW, "10:00"))));
        stubStats(new AppointmentStats(1L, 1L, 0L, 0L, 0L, 0, 0.0), 31);

        AppointmentDashboardResponse response = queryService.getAllAppointments(null, null, null, null, 0, 10);

        // the total comes from the cached count, not from a COUNT(*) per request
        assertEquals(31, response.page().getTotalElements());
        assertEquals(4, response.page().getTotalPages());
        verify(appointmentRepository, never()).findAll(any(Pageable.class));
        verify(appointmentRepository, never()).count();
        assertEquals("John Doe", response.page().getContent().get(0).customerName());
        assertEquals(1L, response.stats().total());
    }

    @Test
    void testGetAllAppointments_BlankFiltersMeanNoFilter() {
        when(appointmentRepository.findPageWithoutCount(any(Pageable.class))).thenReturn(new SliceImpl<>(List.of()));
        stubStats(new AppointmentStats(4L, 2L, 1L, 1L, 0L, 0, 25.0), 4);

        AppointmentDashboardResponse response = queryService.getAllAppointments("", "  ", null, null, 0, 10);

        assertEquals(25, response.stats().progress());
        verify(appointmentRepository, never()).findAll(any(Specification.class), any(Pageable.class));
    }

    @Test
    @SuppressWarnings("unchecked")
    void testGetAllAppointments_SearchUsesASpecificationWithItsCount() {
        when(appointmentRepository.findAll(any(Specification.class), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of()));
        stubStats(new AppointmentStats(0L, 0L, 0L, 0L, 0L, 0, 0.0), 0);

        queryService.getAllAppointments("PENDING", "John", null, null, 0, 10);
        queryService.getAllAppointments(null, "john@test.com", null, null, 0, 10);
        queryService.getAllAppointments("OVERDUE", "john", null, null, 0, 10);

        verify(appointmentRepository, times(3)).findAll(any(Specification.class), any(Pageable.class));
        verify(appointmentRepository, never()).findPageWithoutCount(any(Pageable.class));
        verify(appointmentRepository, never()).findByStatus(any(), any(Pageable.class));
    }

    @Test
    @SuppressWarnings("unchecked")
    void testGetAllAppointments_StatusViewsCountTheirOwnRowsRatherThanTrustTheCache() {
        // The counters are stale (a dropped eviction, a Redis error: the caches fail open) and say
        // 12 pending where there are 34. The pager divides the TOTAL into pages, so a total that
        // does not match the rows the query returns hides rows behind a page count that is too low.
        stubStats(new AppointmentStats(40L, 12L, 20L, 8L, 3L, 0, 0.0), 40);
        when(appointmentRepository.findByStatus(eq(AppointmentStatus.PENDING), any(Pageable.class)))
                .thenReturn(new SliceImpl<>(fullPageOfTen(), PageRequest.of(0, 10), true));
        when(appointmentRepository.countByStatus(AppointmentStatus.PENDING)).thenReturn(34L);
        when(appointmentRepository.findByStatusAndBookingDateBefore(any(), any(), any(Pageable.class)))
                .thenReturn(new SliceImpl<>(fullPageOfTen(), PageRequest.of(0, 10), true));
        when(appointmentRepository.countByStatusAndBookingDateBefore(
                        eq(AppointmentStatus.PENDING), eq(LocalDate.now(CLOCK))))
                .thenReturn(17L);

        assertEquals(
                34,
                queryService
                        .getAllAppointments("pending", null, null, null, 0, 10)
                        .page()
                        .getTotalElements());
        assertEquals(
                4,
                queryService
                        .getAllAppointments("pending", null, null, null, 0, 10)
                        .page()
                        .getTotalPages());
        assertEquals(
                17,
                queryService
                        .getAllAppointments("OVERDUE", null, null, null, 0, 10)
                        .page()
                        .getTotalElements());

        // Still no Specification/COUNT(*) pair: the count is the status index's own.
        verify(appointmentRepository, never()).findAll(any(Specification.class), any(Pageable.class));
    }

    @Test
    void testGetAllAppointments_CancelledRowsAreCountedNotDerivedFromTheOtherCounters() {
        // The dashboard snapshot is stale: the filtered pager must get its own count.
        stubStats(new AppointmentStats(10L, 10L, 0L, 0L, 0L, 0, 0.0), 21);
        when(appointmentRepository.findByStatus(eq(AppointmentStatus.CANCELLED), any(Pageable.class)))
                .thenReturn(new SliceImpl<>(fullPageOfTen(), PageRequest.of(0, 10), true));
        when(appointmentRepository.countByStatus(AppointmentStatus.CANCELLED)).thenReturn(12L);

        assertEquals(
                12,
                queryService
                        .getAllAppointments("CANCELLED", null, null, null, 0, 10)
                        .page()
                        .getTotalElements());
    }

    @Test
    void testGetAllAppointments_AStatusPageThatSettlesItsOwnTotalRunsNoCountQuery() {
        // A first page the rows do not fill is the whole result: counting it again would be waste.
        stubStats(new AppointmentStats(40L, 12L, 20L, 8L, 3L, 0, 0.0), 40);
        when(appointmentRepository.findByStatus(eq(AppointmentStatus.PENDING), any(Pageable.class)))
                .thenReturn(new SliceImpl<>(
                        List.of(appointment(1, AppointmentStatus.PENDING, TOMORROW, "10:00")),
                        PageRequest.of(0, 10),
                        false));

        assertEquals(
                1,
                queryService
                        .getAllAppointments("PENDING", null, null, null, 0, 10)
                        .page()
                        .getTotalElements());
        verify(appointmentRepository, never()).countByStatus(any());
    }

    @Test
    void testGetAllAppointments_NewestFirst() {
        when(appointmentRepository.findPageWithoutCount(any(Pageable.class))).thenReturn(new SliceImpl<>(List.of()));
        stubStats(new AppointmentStats(0L, 0L, 0L, 0L, 0L, 0, 0.0), 0);
        org.mockito.ArgumentCaptor<Pageable> pageable = org.mockito.ArgumentCaptor.forClass(Pageable.class);

        queryService.getAllAppointments(null, null, null, null, 2, 50);

        verify(appointmentRepository).findPageWithoutCount(pageable.capture());
        assertEquals(
                org.springframework.data.domain.Sort.by(
                        org.springframework.data.domain.Sort.Order.desc("bookingDate"),
                        org.springframework.data.domain.Sort.Order.desc("bookingTime"),
                        org.springframework.data.domain.Sort.Order.desc("id")),
                pageable.getValue().getSort());
        assertEquals(100, pageable.getValue().getOffset());
    }

    @Test
    void testGetAllAppointments_DateRangeUsesTheSpecificationPathWithItsOwnCount() {
        when(appointmentRepository.findAll(any(Specification.class), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(appointment(1, AppointmentStatus.PENDING, TOMORROW, "10:00"))));
        stubStats(new AppointmentStats(1L, 1L, 0L, 0L, 0L, 0, 0.0), 1);

        AppointmentDashboardResponse response =
                queryService.getAllAppointments(null, null, TOMORROW, TOMORROW.plusDays(6), 0, 100);

        assertEquals(1, response.page().getTotalElements());
        verify(appointmentRepository).findAll(any(Specification.class), any(Pageable.class));
        verify(appointmentRepository, never()).findPageWithoutCount(any(Pageable.class));
    }

    @Test
    void testGetAllAppointments_InvertedDateRangeIsRejected() {
        assertThrows(
                IllegalArgumentException.class,
                () -> queryService.getAllAppointments(null, null, TOMORROW.plusDays(1), TOMORROW, 0, 10));
        verifyNoInteractions(appointmentRepository);
    }

    @Test
    void testGetAllAppointments_UnknownStatusIsRejected() {
        IllegalArgumentException ex = assertThrows(
                IllegalArgumentException.class,
                () -> queryService.getAllAppointments("BOGUS", null, null, null, 0, 10));
        assertTrue(ex.getMessage().contains("Unknown status"));
        verifyNoInteractions(statsService);
    }

    @Test
    void testGetAppointmentById() {
        when(appointmentRepository.findById(1L))
                .thenReturn(Optional.of(appointment(1, AppointmentStatus.PENDING, TOMORROW, "10:00")));
        assertEquals(1L, queryService.getAppointmentById(1L).id());
        when(appointmentRepository.findById(2L)).thenReturn(Optional.empty());
        assertThrows(ResourceNotFoundException.class, () -> queryService.getAppointmentById(2L));
    }

    @Test
    void testGetAllAppointments_SliceHasNextRaisesUnderstatedCachedTotal() {
        // The unfiltered view is the whole table, so it keeps the cached row count — with the
        // slice's own floor, so a stale count can never swallow the page that follows.
        stubStats(new AppointmentStats(10L, 10L, 0L, 0L, 0L, 0, 0.0), 10);
        when(appointmentRepository.findPageWithoutCount(any(Pageable.class)))
                .thenReturn(new SliceImpl<>(fullPageOfTen(), PageRequest.of(0, 10), true));

        AppointmentDashboardResponse response = queryService.getAllAppointments(null, null, null, null, 0, 10);

        assertEquals(11, response.page().getTotalElements());
        assertEquals(2, response.page().getTotalPages());
        assertTrue(response.page().hasNext());
    }

    /** Ten rows: a page that a size of 10 fills exactly, so a total has to come from somewhere. */
    private List<Appointment> fullPageOfTen() {
        return java.util.stream.IntStream.rangeClosed(1, 10)
                .mapToObj(id -> appointment(id, AppointmentStatus.PENDING, TOMORROW, "10:00"))
                .toList();
    }

    private void stubStats(AppointmentStats stats, long rowCount) {
        when(statsService.getStatsCached()).thenReturn(new AppointmentStatsSnapshot(stats, rowCount));
    }

    @Test
    void testPaginationRejectsNegativeBoundsAndIntegerOffsetOverflow() {
        assertThrows(
                IllegalArgumentException.class, () -> queryService.getAllAppointments(null, null, null, null, -1, 10));
        assertThrows(
                IllegalArgumentException.class, () -> queryService.getAllAppointments(null, null, null, null, 0, 0));
        assertThrows(
                IllegalArgumentException.class,
                () -> queryService.getAllAppointments(null, null, null, null, 21_474_837, 100));
        assertThrows(
                IllegalArgumentException.class, () -> queryService.getMyAppointments("john@test.com", 21_474_837, 100));
        verifyNoInteractions(appointmentRepository, statsService);
    }

    @Test
    void testNullEntityToResponse() {
        assertNull(AppointmentResponse.fromEntity(null));
    }
}
