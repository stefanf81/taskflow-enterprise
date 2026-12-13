package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import com.example.taskflow.catalog.ServiceItem;
import com.example.taskflow.catalog.internal.ServiceItemRepository;
import com.example.taskflow.review.internal.ReviewRepository;
import java.math.BigDecimal;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/** The dashboard counters as the database computes them (PostgreSQL, like every context test). */
@SpringBootTest(properties = {"app.rate-limit.enabled=false"})
class AppointmentStatsQueryIntegrationTest {

    private static final LocalDate TODAY = LocalDate.of(2026, 12, 7);

    @Autowired
    private AppointmentRepository appointments;

    @Autowired
    private ReviewRepository reviews;

    @Autowired
    private ServiceItemRepository services;

    private int slot;

    @BeforeEach
    void setUp() {
        reviews.deleteAll();
        appointments.deleteAll();
    }

    @Test
    void anEmptyTableGivesZeros() {
        AppointmentStatsSnapshot snapshot = appointments.getAppointmentStats(TODAY);

        assertEquals(new AppointmentStats(0, 0, 0, 0, 0, 0, 0.0), snapshot.stats());
        assertEquals(0, snapshot.rowCount());
    }

    @Test
    void countsPerStatusOverdueAndRevenueWithTheLegacyPriceFallback() {
        ServiceItem haircut = services.findByName("Classic Haircut").orElseThrow();
        save(AppointmentStatus.PENDING, TODAY.minusDays(1), haircut, null); // overdue
        save(AppointmentStatus.PENDING, TODAY, haircut, null); // today: not overdue
        save(AppointmentStatus.APPROVED, TODAY.minusDays(3), haircut, new BigDecimal("30.00"));
        save(AppointmentStatus.APPROVED, TODAY.minusDays(2), haircut, null); // legacy: live price
        save(AppointmentStatus.DENIED, TODAY.minusDays(5), haircut, new BigDecimal("99.00"));
        save(AppointmentStatus.CANCELLED, TODAY.minusDays(5), haircut, new BigDecimal("99.00"));

        AppointmentStatsSnapshot snapshot = appointments.getAppointmentStats(TODAY);
        AppointmentStats stats = snapshot.stats();

        assertEquals(5, stats.total(), "cancelled bookings are not counted");
        assertEquals(6, snapshot.rowCount(), "pagination includes cancelled bookings");
        assertEquals(2, stats.pending());
        assertEquals(2, stats.approved());
        assertEquals(1, stats.denied());
        assertEquals(1, stats.overdue());
        assertEquals(40, stats.progress());
        assertEquals(30.0 + haircut.getPrice().doubleValue(), stats.approvedRevenue(), 0.001);
    }

    private void save(AppointmentStatus status, LocalDate date, ServiceItem service, BigDecimal price) {
        // A barber per row: active rows of one barber may not overlap.
        Appointment item = new Appointment(
                "Stats " + slot,
                "stats" + slot + "@example.com",
                "555",
                "Stats Barber " + slot++,
                date,
                "10:00",
                service.getName());
        item.setService(service);
        item.setPriceAtBooking(price);
        item.setStatus(status);
        appointments.save(item);
    }
}
