package com.example.taskflow.appointment.internal;

import com.example.taskflow.appointment.AppointmentStats;
import com.example.taskflow.appointment.AppointmentStatus;
import com.example.taskflow.appointment.CalendarAppointmentResponse;
import java.time.LocalDate;
import java.util.List;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Slice;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface AppointmentRepository extends JpaRepository<Appointment, Long>, JpaSpecificationExecutor<Appointment> {

    /**
     * One page of every appointment without the {@code COUNT(*)} that {@code findAll(Pageable)} runs
     * on each call (a full scan that was nearly all of the dashboard's database time). The caller
     * supplies the total from the cached count.
     */
    @Query("SELECT a FROM Appointment a")
    Slice<Appointment> findPageWithoutCount(Pageable pageable);

    @Query("""
        SELECT new com.example.taskflow.appointment.CalendarAppointmentResponse(
            a.id, a.customerName, a.customerEmail, a.customerPhone, a.barberName,
            a.bookingDate, a.bookingTime, a.bookingEndTime, a.serviceType, a.status)
        FROM Appointment a
        WHERE a.bookingDate BETWEEN :from AND :to
          AND a.status IN (com.example.taskflow.appointment.AppointmentStatus.PENDING,
                           com.example.taskflow.appointment.AppointmentStatus.APPROVED)
        ORDER BY a.bookingDate, a.bookingTime, a.id
    """)
    List<CalendarAppointmentResponse> findCalendarAppointments(
            @Param("from") LocalDate from, @Param("to") LocalDate to);

    /**
     * One page of a status, without a count query. The caller pairs it with {@link #countByStatus}
     * only where the page does not already settle its own total.
     */
    Slice<Appointment> findByStatus(AppointmentStatus status, Pageable pageable);

    /**
     * Rows with one status: the exact total behind a status-filtered page, rather than a cached
     * counter. {@code COUNT(*)}, not the derived query's {@code COUNT(a.id)}: PostgreSQL then answers
     * from {@code idx_appointment_status_date} (V4) with an index-only scan, while counting the id
     * column read the heap (APPROVED at 287k rows: 22-25 ms vs 12-15 ms, BENCHMARKS.md §72).
     */
    @Query("SELECT COUNT(*) FROM Appointment a WHERE a.status = :status")
    long countByStatus(@Param("status") AppointmentStatus status);

    /** One page of a status before a date (the OVERDUE view), without a count query. */
    Slice<Appointment> findByStatusAndBookingDateBefore(AppointmentStatus status, LocalDate date, Pageable pageable);

    /**
     * Rows with one status before a date: the exact total behind the OVERDUE page, matching
     * {@code idx_appointment_status_date} (status, booking_date) from V4 exactly. {@code COUNT(*)}
     * for the same index-only scan as {@link #countByStatus}.
     */
    @Query("SELECT COUNT(*) FROM Appointment a WHERE a.status = :status AND a.bookingDate < :date")
    long countByStatusAndBookingDateBefore(@Param("status") AppointmentStatus status, @Param("date") LocalDate date);

    Appointment findByPublicId(String publicId);

    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT a FROM Appointment a WHERE a.publicId = :publicId")
    java.util.Optional<Appointment> findByPublicIdForUpdate(@Param("publicId") String publicId);

    Appointment findByIdempotencyKey(String idempotencyKey);

    /**
     * Case-insensitive e-mail match with an explicit {@code lower(col) = lower(:email)} so
     * PostgreSQL can use the functional index from V28 (the derived
     * {@code IgnoreCase} query generates {@code upper(col) = upper(?)}, which no plain
     * B-tree index can serve).
     */
    @Query(
            value = "SELECT a FROM Appointment a WHERE lower(a.customerEmail) = lower(:email)",
            countQuery = "SELECT COUNT(a) FROM Appointment a WHERE lower(a.customerEmail) = lower(:email)")
    Page<Appointment> findByCustomerEmailIgnoreCase(@Param("email") String email, Pageable pageable);

    /**
     * Number of PENDING/APPROVED bookings an e-mail address holds that have not started yet:
     * later dates, or today at/after {@code fromTime} (HH:mm). A booking that already took
     * place earlier today no longer counts; cancelled and declined bookings never do.
     */
    @Query("""
        SELECT COUNT(a) FROM Appointment a
        WHERE lower(a.customerEmail) = lower(:email)
          AND (a.bookingDate > :today OR (a.bookingDate = :today AND a.bookingTime >= :fromTime))
          AND a.status IN (com.example.taskflow.appointment.AppointmentStatus.PENDING,
                           com.example.taskflow.appointment.AppointmentStatus.APPROVED)
    """)
    long countUpcoming(
            @Param("email") String email, @Param("today") LocalDate today, @Param("fromTime") String fromTime);

    @Query(
            "SELECT a.id FROM Appointment a WHERE a.bookingDate = :date AND a.reminderSent = :reminderSent AND a.status = :status")
    List<Long> findReminderIds(
            @Param("date") LocalDate date,
            @Param("reminderSent") boolean reminderSent,
            @Param("status") AppointmentStatus status);

    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT a FROM Appointment a WHERE a.id = :id")
    java.util.Optional<Appointment> findByIdForUpdate(@Param("id") Long id);

    /**
     * PENDING/APPROVED intervals of one barber on one date. Overlap checks use the end time
     * stored at booking, without loading appointment entities or touching the service.
     */
    @Query("""
        SELECT new com.example.taskflow.appointment.internal.BookingInterval(
            a.id, a.barberName, a.bookingTime, a.bookingEndTime) FROM Appointment a
        WHERE a.barberName = :barberName
          AND a.bookingDate = :bookingDate
          AND a.status IN (com.example.taskflow.appointment.AppointmentStatus.PENDING,
                           com.example.taskflow.appointment.AppointmentStatus.APPROVED)
        ORDER BY a.bookingTime
    """)
    List<BookingInterval> findActiveForBarberOnDate(
            @Param("barberName") String barberName, @Param("bookingDate") LocalDate bookingDate);

    /** PENDING/APPROVED appointments of every barber on one date (used by "No Preference"). */
    @Query("""
        SELECT new com.example.taskflow.appointment.internal.BookingInterval(
            a.id, a.barberName, a.bookingTime, a.bookingEndTime) FROM Appointment a
        WHERE a.bookingDate = :bookingDate
          AND a.status IN (com.example.taskflow.appointment.AppointmentStatus.PENDING,
                           com.example.taskflow.appointment.AppointmentStatus.APPROVED)
        ORDER BY a.bookingTime
    """)
    List<BookingInterval> findActiveOnDate(@Param("bookingDate") LocalDate bookingDate);

    /** PENDING/APPROVED appointments of one barber within an inclusive date range. */
    @Query("""
        SELECT a FROM Appointment a
        WHERE a.barberName = :barberName
          AND a.bookingDate >= :startDate
          AND a.bookingDate <= :endDate
          AND a.status IN (com.example.taskflow.appointment.AppointmentStatus.PENDING,
                           com.example.taskflow.appointment.AppointmentStatus.APPROVED)
        ORDER BY a.bookingDate, a.bookingTime
    """)
    List<Appointment> findActiveForBarberInRange(
            @Param("barberName") String barberName,
            @Param("startDate") LocalDate startDate,
            @Param("endDate") LocalDate endDate);

    /**
     * Dashboard counters, from two index-only reads instead of one scan of the whole table joined
     * to its services (BENCHMARKS.md §90): the counts per status from
     * {@code idx_appointment_status_date}, and the revenue of APPROVED rows from the V46 partial
     * index. {@code total} excludes cancelled bookings (a cancelled booking used to be deleted and
     * never counted). An empty table gives zeros.
     */
    default AppointmentStatsSnapshot getAppointmentStats(LocalDate today) {
        long pending = 0;
        long approved = 0;
        long denied = 0;
        long overdue = 0;
        long rowCount = 0;
        for (StatusCount row : countPerStatus(today)) {
            rowCount += row.count();
            switch (row.status()) {
                case PENDING -> {
                    pending = row.count();
                    overdue = row.before();
                }
                case APPROVED -> approved = row.count();
                case DENIED -> denied = row.count();
                case CANCELLED -> {}
            }
        }
        AppointmentStats stats = new AppointmentStats(
                pending + approved + denied, pending, approved, denied, overdue, 0, approvedRevenue());
        return new AppointmentStatsSnapshot(stats, rowCount);
    }

    /** Rows per status, and how many of them are dated before {@code today}. */
    @Query("SELECT new com.example.taskflow.appointment.internal.StatusCount(a.status, COUNT(*), "
            + "SUM(CASE WHEN a.bookingDate < :today THEN 1L ELSE 0L END)) "
            + "FROM Appointment a GROUP BY a.status")
    List<StatusCount> countPerStatus(@Param("today") LocalDate today);

    /**
     * Revenue of APPROVED bookings: the price snapshotted at booking time, falling back to the live
     * service price only for legacy rows that have none.
     */
    @Query("SELECT COALESCE(SUM(CAST(COALESCE(a.priceAtBooking, s.price) AS double)), 0.0) "
            + "FROM Appointment a LEFT JOIN a.service s "
            + "WHERE a.status = com.example.taskflow.appointment.AppointmentStatus.APPROVED")
    double approvedRevenue();
}
