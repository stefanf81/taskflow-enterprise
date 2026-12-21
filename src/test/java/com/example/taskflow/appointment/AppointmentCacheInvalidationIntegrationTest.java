package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.*;

import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.barber.AvailabilityChangedEvent;
import com.example.taskflow.barber.Barber;
import com.example.taskflow.barber.BarberRequest;
import com.example.taskflow.barber.BarberSchedule;
import com.example.taskflow.barber.BarberService;
import com.example.taskflow.barber.BarberTimeOffRequest;
import com.example.taskflow.barber.internal.BarberRepository;
import com.example.taskflow.barber.internal.BarberScheduleRepository;
import com.example.taskflow.barber.internal.BarberTimeOffRepository;
import com.example.taskflow.catalog.ServiceItem;
import com.example.taskflow.catalog.internal.ServiceItemRepository;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * User-visible availability-cache correctness: every availability mutation must
 * evict both the concrete-barber key and the "First Available" aggregate key,
 * and only after the transaction commits.
 */
@SpringBootTest(properties = {"app.rate-limit.enabled=false", "spring.cache.type=simple"})
class AppointmentCacheInvalidationIntegrationTest {

    @Autowired
    private CacheManager cacheManager;

    @Autowired
    private BusySlotsService busySlotsService;

    @Autowired
    private AppointmentBookingService bookingService;

    @Autowired
    private AppointmentLifecycleService lifecycleService;

    @Autowired
    private BarberService barberService;

    @Autowired
    private AppointmentStatsService statsService;

    @Autowired
    private AppointmentRepository appointmentRepository;

    @Autowired
    private BarberRepository barberRepository;

    @Autowired
    private BarberScheduleRepository barberScheduleRepository;

    @Autowired
    private BarberTimeOffRepository barberTimeOffRepository;

    @Autowired
    private ServiceItemRepository serviceItemRepository;

    @Autowired
    private ApplicationEventPublisher eventPublisher;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private Clock clock;

    private TransactionTemplate transactionTemplate;

    private static final String BARBER = "Alex the Barber";
    private static final String SERVICE = "Classic Haircut";
    /** A Thursday inside the booking window (bookings must be in the future and within 90 days). */
    private static final LocalDate DATE = LocalDate.now()
            .plusDays(7)
            .with(java.time.temporal.TemporalAdjusters.nextOrSame(java.time.DayOfWeek.THURSDAY));

    private Cache busySlotsCache;

    @Autowired
    private com.example.taskflow.review.internal.ReviewRepository reviewRepository;

    @BeforeEach
    void setUp() {
        // reviews.appointment_id is ON DELETE RESTRICT (V27): delete the seeded reviews first
        reviewRepository.deleteAll();
        appointmentRepository.deleteAll();
        barberTimeOffRepository.deleteAll();
        barberScheduleRepository.deleteAll();
        barberRepository.deleteAll();
        serviceItemRepository.deleteAll();

        Cache cache = cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE);
        assertNotNull(cache);
        cache.clear();
        busySlotsCache = cache;
        Cache statsCache = cacheManager.getCache(AppointmentStatsService.STATS_CACHE);
        if (statsCache != null) {
            statsCache.clear();
        }

        transactionTemplate = new TransactionTemplate(transactionManager);
        serviceItemRepository.save(new ServiceItem(SERVICE, new BigDecimal("25.00"), 30, "hair", ""));

        Barber barber = new Barber(BARBER, "alex@taskflow.com", "555-1234");
        barber = barberRepository.save(barber);

        BarberSchedule schedule = new BarberSchedule();
        schedule.setBarber(barber);
        schedule.setDayOfWeek(DATE.getDayOfWeek().getValue());
        schedule.setStartTime(LocalTime.of(9, 0));
        schedule.setEndTime(LocalTime.of(17, 0));
        barberScheduleRepository.save(schedule);
    }

    private void primeAvailability() {
        busySlotsService.getBusySlots(BARBER, DATE.toString());
        busySlotsService.getBusySlots(AppointmentBookingService.NO_PREFERENCE_BARBER, DATE.toString());
        assertNotNull(busySlotsCache.get(BARBER + "-" + DATE));
        assertNotNull(busySlotsCache.get(AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + DATE));
    }

    private void assertAvailabilityEvicted() {
        assertNull(busySlotsCache.get(BARBER + "-" + DATE), "concrete busy-slots entry must be evicted");
        assertNull(
                busySlotsCache.get(AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + DATE),
                "First Available aggregate must be evicted");
    }

    private AppointmentCreateRequest bookingRequest(String time) {
        return new AppointmentCreateRequest("John Doe", "john@test.com", "555-0000", BARBER, DATE, time, SERVICE);
    }

    @Test
    void booking_evictsConcreteAndAggregateAndStats() {
        primeAvailability();
        statsService.getStatsCached();
        Cache stats = cacheManager.getCache(AppointmentStatsService.STATS_CACHE);
        String key = AppointmentStatsService.statsKey(LocalDate.now(clock));
        assertNotNull(stats.get(key));

        bookingService.createAppointment(bookingRequest("10:00"), null);

        assertAvailabilityEvicted();
        assertNull(stats.get(key));
    }

    @Test
    void approvingPendingBooking_evictsStatsButKeepsAvailability() {
        var created = bookingService.createAppointment(bookingRequest("10:00"), null);
        primeAvailability();
        statsService.getStatsCached();
        Cache stats = cacheManager.getCache(AppointmentStatsService.STATS_CACHE);
        String key = AppointmentStatsService.statsKey(LocalDate.now(clock));
        assertNotNull(stats.get(key));

        lifecycleService.updateAppointmentStatus(created.appointment().id(), new AppointmentUpdateRequest("APPROVED"));

        assertNull(stats.get(key));
        assertNotNull(busySlotsCache.get(BARBER + "-" + DATE));
        assertNotNull(busySlotsCache.get(AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + DATE));
    }

    @Test
    void aggregateReflectsBookingImmediately() {
        primeAvailability();

        bookingService.createAppointment(bookingRequest("10:00"), null);

        List<String> aggregate =
                busySlotsService.getBusySlots(AppointmentBookingService.NO_PREFERENCE_BARBER, DATE.toString());
        assertTrue(
                aggregate.contains("10:00"),
                "the only barber is now booked, so 10:00 must be busy for First Available");
        assertTrue(busySlotsService.getBusySlots(BARBER, DATE.toString()).contains("10:00"));
    }

    /**
     * Services longer than one grid step get a length-aware busy list. It is cached per duration
     * (it used to cost four queries per public request) and must be evicted by the same events.
     */
    @Test
    void lengthAwareBusySlots_areCachedPerDurationAndEvictedByABooking() {
        serviceItemRepository.save(new ServiceItem("Long Cut", new BigDecimal("60.00"), 90, "hair", ""));
        // Saved straight through the repository, so the cached catalog list must be dropped by hand
        // (CatalogService mutations evict it themselves).
        cacheManager.getCache("services").clear();
        String key = BARBER + "-" + DATE + "-90";
        String aggregateKey = AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + DATE + "-90";

        List<String> before = busySlotsService.getBusySlots(BARBER, DATE.toString(), 90);
        busySlotsService.getBusySlots(AppointmentBookingService.NO_PREFERENCE_BARBER, DATE.toString(), 90);
        assertNotNull(busySlotsCache.get(key), "the 90-minute list must be cached under its own key");
        assertNotNull(busySlotsCache.get(aggregateKey));
        // A different length is a different list, not a hit on the 90-minute entry.
        assertNull(busySlotsCache.get(BARBER + "-" + DATE + "-120"));
        // 16:00 + 90 minutes runs past the 17:00 closing time; 09:00 is free.
        assertTrue(before.contains("16:00"));
        assertFalse(before.contains("09:00"));

        bookingService.createAppointment(bookingRequest("10:00"), null);

        assertNull(busySlotsCache.get(key), "a booking must evict the length-aware list");
        assertNull(busySlotsCache.get(aggregateKey), "...and its First Available aggregate");
        List<String> after = busySlotsService.getBusySlots(BARBER, DATE.toString(), 90);
        assertTrue(after.contains("09:00"), "09:00 + 90 minutes now overlaps the 10:00 booking");
    }

    @Test
    void statusChange_evictsBoth() {
        var created = bookingService.createAppointment(bookingRequest("10:00"), null);
        primeAvailability();

        lifecycleService.updateAppointmentStatus(created.appointment().id(), new AppointmentUpdateRequest("DENIED"));

        assertAvailabilityEvicted();
    }

    @Test
    void delete_evictsBoth() {
        var created = bookingService.createAppointment(bookingRequest("10:00"), null);
        primeAvailability();

        lifecycleService.deleteAppointment(created.appointment().id());

        assertAvailabilityEvicted();
    }

    @Test
    void publicCancel_evictsBoth() {
        var created = bookingService.createAppointment(bookingRequest("10:00"), null);
        primeAvailability();

        lifecycleService.publicCancelAppointment(created.appointment().publicId(), "john@test.com");

        assertAvailabilityEvicted();
    }

    @Test
    void timeOff_evictsBothForEveryDateInRange() {
        LocalDate secondDate = DATE.plusDays(1);
        busySlotsService.getBusySlots(BARBER, DATE.toString());
        busySlotsService.getBusySlots(AppointmentBookingService.NO_PREFERENCE_BARBER, DATE.toString());
        busySlotsService.getBusySlots(BARBER, secondDate.toString());
        busySlotsService.getBusySlots(AppointmentBookingService.NO_PREFERENCE_BARBER, secondDate.toString());

        Long barberId = barberRepository.findByName(BARBER).orElseThrow().getId();
        barberService.addTimeOff(barberId, new BarberTimeOffRequest(DATE, secondDate, "Vacation", null));

        assertNull(busySlotsCache.get(BARBER + "-" + DATE));
        assertNull(busySlotsCache.get(AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + DATE));
        assertNull(busySlotsCache.get(BARBER + "-" + secondDate));
        assertNull(busySlotsCache.get(AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + secondDate));
    }

    @Test
    void createBarber_invalidatesWholeAvailabilityCache() {
        primeAvailability();

        barberService.createBarber(new BarberRequest("New Barber", "new@taskflow.com", "555-2222"));

        assertAvailabilityEvicted();
    }

    @Test
    void rolledBackTransaction_doesNotEvict() {
        primeAvailability();

        // Publish the availability event inside a transaction that then rolls
        // back: the AFTER_COMMIT listener must not run, so the primed entries
        // survive. This is the property the previous in-transaction eviction
        // could not provide.
        assertThrows(
                IllegalStateException.class,
                () -> transactionTemplate.executeWithoutResult(status -> {
                    eventPublisher.publishEvent(AvailabilityChangedEvent.single(BARBER, DATE));
                    throw new IllegalStateException("forced rollback");
                }));

        assertNotNull(busySlotsCache.get(BARBER + "-" + DATE));
        assertNotNull(busySlotsCache.get(AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + DATE));
    }
}
