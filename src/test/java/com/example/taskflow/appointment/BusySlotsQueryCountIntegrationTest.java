package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.example.taskflow.barber.Barber;
import com.example.taskflow.barber.internal.BarberRepository;
import com.example.taskflow.catalog.CatalogService;
import com.example.taskflow.catalog.ServiceItemRequest;
import com.example.taskflow.catalog.ServiceItemResponse;
import jakarta.persistence.EntityManagerFactory;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * Both clients send the service with every busy-slots request. Once the catalog and the slot list
 * are cached, answering it must not touch the database: the service's length used to be looked up
 * with a query on every request, so the public endpoint borrowed a connection even on a cache hit.
 * Nor may it open a transaction: that costs a session per request for an answer already in the cache.
 */
@SpringBootTest(properties = {"app.rate-limit.enabled=false", "app.schedulers.enabled=false"})
class BusySlotsQueryCountIntegrationTest {

    @Autowired
    private AppointmentBookingService bookingService;

    @Autowired
    private BarberRepository barberRepository;

    @Autowired
    private CatalogService catalogService;

    @Autowired
    private Clock clock;

    @Autowired
    private EntityManagerFactory entityManagerFactory;

    @Test
    void aWarmLookupForAServiceRunsNoStatementAndOpensNoSession() {
        String service = anyActiveService();
        String date = LocalDate.now(clock).plusDays(1).toString();

        List<String> barbers = new ArrayList<>(List.of(AppointmentBookingService.NO_PREFERENCE_BARBER));
        barberRepository.findAllByOrderByIdAsc().stream()
                .findFirst()
                .map(Barber::getName)
                .ifPresent(barbers::add);

        for (String barber : barbers) {
            bookingService.getBusySlots(barber, date, service); // fills the caches
            bookingService.getBusySlots(barber, date); // a list of its own
            Work warm = workDuring(() -> bookingService.getBusySlots(barber, date, service));
            assertEquals(new Work(0, 0), warm, barber);
            assertEquals(new Work(0, 0), workDuring(() -> bookingService.getBusySlots(barber, date)), barber);
        }
    }

    @Test
    void aMissReadsInOneTransaction() {
        Barber barber = barberRepository.findAllByOrderByIdAsc().getFirst();
        // A date no other test asks for, so the first lookup is not cached.
        String date = LocalDate.now(clock).plusDays(6).toString();

        Work miss = workDuring(() -> bookingService.getBusySlots(barber.getName(), date));

        assertEquals(1, miss.sessions());
        assertTrue(miss.statements() > 0);
    }

    private record Work(long statements, long sessions) {}

    private String anyActiveService() {
        List<ServiceItemResponse> services = catalogService.getAllServices();
        return services.isEmpty()
                ? catalogService
                        .createService(new ServiceItemRequest(
                                "Query Count Cut", new BigDecimal("20.00"), 30, "hair", null, null))
                        .name()
                : services.getFirst().name();
    }

    private Work workDuring(Runnable action) {
        Statistics statistics =
                entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        boolean wasEnabled = statistics.isStatisticsEnabled();
        statistics.setStatisticsEnabled(true);
        statistics.clear();
        try {
            action.run();
            return new Work(statistics.getPrepareStatementCount(), statistics.getSessionOpenCount());
        } finally {
            statistics.setStatisticsEnabled(wasEnabled);
        }
    }
}
