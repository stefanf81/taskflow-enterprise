package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import com.example.taskflow.catalog.CatalogService;
import com.example.taskflow.catalog.ServiceItemResponse;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentMatchers;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.redis.RedisConnectionFailureException;

/**
 * Verifies the eviction primitives. {@code evictIfPresent} (blocking DEL) and
 * {@code invalidate} (blocking scan+delete) must be used instead of
 * {@code evict}/{@code clear}, which are asynchronous with the production
 * Lettuce-backed Redis cache writer.
 */
@ExtendWith(MockitoExtension.class)
class AppointmentStatsServiceTest {

    @Mock
    private CacheManager cacheManager;

    @Mock
    private Cache busySlotsCache;

    @Mock
    private CatalogService catalogService;

    @Mock
    private Cache statsCache;

    @Mock
    private AppointmentRepository appointmentRepository;

    /** Late evening UTC = already the next day in Tokyo: "today" must follow the shop clock. */
    private static final java.time.Clock CLOCK =
            java.time.Clock.fixed(java.time.Instant.parse("2026-10-11T23:30:00Z"), java.time.ZoneId.of("Asia/Tokyo"));

    /** A bookable day: four days after the clock's "today" (2026-10-12 in Tokyo). */
    private static final LocalDate DAY = LocalDate.of(2026, 10, 16);

    private AppointmentStatsService service;

    @BeforeEach
    void setUp() {
        service = new AppointmentStatsService(
                cacheManager, CLOCK, catalogService, appointmentRepository, BookingProperties.defaults());
    }

    @Test
    void clearAvailabilityCache_shouldEvictConcreteAndSentinelWithImmediatePrimitive() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);

        service.clearAvailabilityCache("Alex the Barber", DAY, DAY);

        verify(busySlotsCache).evictIfPresent("Alex the Barber-2026-10-16");
        verify(busySlotsCache).evictIfPresent(AppointmentBookingService.NO_PREFERENCE_BARBER + "-2026-10-16");
        verify(busySlotsCache, never()).evict(any());
    }

    @Test
    void clearAvailabilityCache_shouldAlsoEvictTheListOfEveryServiceLength() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);
        when(catalogService.getAllServicesWithoutWaiting())
                .thenReturn(List.of(
                        service("Cut", 45),
                        service("Fade", 90),
                        service("Package", 120),
                        service("Fade 2", 90),
                        service("Unmeasured", null)));

        service.clearAvailabilityCache("Alex the Barber", DAY, DAY);

        String sentinel = AppointmentBookingService.NO_PREFERENCE_BARBER;
        for (String barber : List.of("Alex the Barber", sentinel)) {
            verify(busySlotsCache).evictIfPresent(barber + "-2026-10-16");
            verify(busySlotsCache).evictIfPresent(barber + "-2026-10-16-45");
            verify(busySlotsCache).evictIfPresent(barber + "-2026-10-16-60"); // no duration: the default
            verify(busySlotsCache).evictIfPresent(barber + "-2026-10-16-90");
            verify(busySlotsCache).evictIfPresent(barber + "-2026-10-16-120");
        }
        // A duration shared by two services is evicted once.
        verify(busySlotsCache, times(8)).evictIfPresent(contains("-2026-10-16-"));
    }

    @Test
    void clearAvailabilityCache_clearsEverythingWhenTheCatalogCannotBeRead() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);
        when(catalogService.getAllServicesWithoutWaiting()).thenThrow(new RedisConnectionFailureException("down"));

        assertDoesNotThrow(() -> service.clearAvailabilityCache("Alex the Barber", DAY, DAY));

        verify(busySlotsCache).invalidate();
    }

    /** A short range: every date key by key, with the catalog read once for the whole range. */
    @Test
    void clearAvailabilityCache_readsTheCatalogOncePerRange() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);
        when(catalogService.getAllServicesWithoutWaiting()).thenReturn(List.of(service("Fade", 90)));

        service.clearAvailabilityCache("Alex the Barber", DAY, DAY.plusDays(2));

        verify(catalogService, times(1)).getAllServicesWithoutWaiting();
        for (String date : List.of("2026-10-16", "2026-10-17", "2026-10-18")) {
            verify(busySlotsCache).evictIfPresent("Alex the Barber-" + date);
            verify(busySlotsCache).evictIfPresent("Alex the Barber-" + date + "-90");
        }
        verify(busySlotsCache, times(12)).evictIfPresent(any());
        verify(busySlotsCache, never()).invalidate();
    }

    /** Busy slots of a date outside the booking window never reach the cache, so nothing is evicted there. */
    @Test
    void clearAvailabilityCache_skipsDatesOutsideTheBookingWindow() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);
        LocalDate today = LocalDate.of(2026, 10, 12);
        LocalDate lastBookable = today.plusDays(BookingProperties.defaults().maxAdvanceDays());

        service.clearAvailabilityCache("Alex the Barber", today.minusDays(30), today.minusDays(1));
        service.clearAvailabilityCache("Alex the Barber", lastBookable.plusDays(1), lastBookable.plusDays(5));
        verifyNoInteractions(busySlotsCache, catalogService);

        // a range reaching into the window keeps only its bookable dates
        service.clearAvailabilityCache("Alex the Barber", today.minusDays(3), today);
        verify(busySlotsCache).evictIfPresent("Alex the Barber-2026-10-12");
        verify(busySlotsCache).evictIfPresent(AppointmentBookingService.NO_PREFERENCE_BARBER + "-2026-10-12");
        verify(busySlotsCache, times(2)).evictIfPresent(any());
    }

    /** A long time off clears the cache with one scan instead of hundreds of single deletes. */
    @Test
    void clearAvailabilityCache_invalidatesTheCacheForALongRange() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);

        service.clearAvailabilityCache(
                "Alex the Barber", DAY, DAY.plusDays(AppointmentStatsService.MAX_DATES_EVICTED_BY_KEY));

        verify(busySlotsCache).invalidate();
        verify(busySlotsCache, never()).evictIfPresent(any());
        verifyNoInteractions(catalogService);

        // exactly the limit is still evicted key by key
        service.clearAvailabilityCache(
                "Alex the Barber", DAY, DAY.plusDays(AppointmentStatsService.MAX_DATES_EVICTED_BY_KEY - 1));
        verify(busySlotsCache, times(1)).invalidate();
        verify(busySlotsCache, times(2 * AppointmentStatsService.MAX_DATES_EVICTED_BY_KEY))
                .evictIfPresent(any());
    }

    private static ServiceItemResponse service(String name, Integer minutes) {
        return new ServiceItemResponse(1L, name, BigDecimal.TEN, minutes, "hair", null, 0L);
    }

    @Test
    void clearAllBusySlotsCache_shouldInvalidateNotClear() {
        when(cacheManager.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE)).thenReturn(busySlotsCache);

        service.clearAllBusySlotsCache();

        verify(busySlotsCache).invalidate();
        verify(busySlotsCache, never()).clear();
    }

    @Test
    void clearStatsCache_shouldUseImmediateEvict() {
        when(cacheManager.getCache(AppointmentStatsService.STATS_CACHE)).thenReturn(statsCache);

        service.clearStatsCache();

        verify(statsCache).evictIfPresent(AppointmentStatsService.statsKey(LocalDate.of(2026, 10, 12)));
        verify(statsCache, never()).evict(any());
    }

    @Test
    void countersAndRowCountAreReadThroughTheSameCacheEntry() {
        AppointmentStatsSnapshot snapshot =
                new AppointmentStatsSnapshot(new AppointmentStats(3L, 1L, 2L, 0L, 0L, 0, 50.0), 42L);
        when(cacheManager.getCache(AppointmentStatsService.STATS_CACHE)).thenReturn(statsCache);
        when(statsCache.get(
                        eq(AppointmentStatsService.statsKey(LocalDate.of(2026, 10, 12))),
                        ArgumentMatchers.<Callable<AppointmentStatsSnapshot>>any()))
                .thenReturn(snapshot);

        assertSame(snapshot, service.getStatsCached());
        verifyNoInteractions(appointmentRepository);
    }

    @Test
    void failingCacheStore_isBypassedInsteadOfFailingTheDashboard() {
        when(cacheManager.getCache(AppointmentStatsService.STATS_CACHE)).thenReturn(statsCache);
        when(statsCache.get(any(), ArgumentMatchers.<Callable<AppointmentStatsSnapshot>>any()))
                .thenThrow(new RedisConnectionFailureException("Redis command timed out"));
        AppointmentStatsSnapshot snapshot =
                new AppointmentStatsSnapshot(new AppointmentStats(3L, 1L, 2L, 0L, 0L, 0, 50.0), 7L);
        when(appointmentRepository.getAppointmentStats(LocalDate.of(2026, 10, 12)))
                .thenReturn(snapshot);

        assertSame(snapshot, service.getStatsCached());
        verify(appointmentRepository, never()).count();
    }

    @Test
    void failingQuery_propagatesAsItsOwnError() {
        when(cacheManager.getCache(AppointmentStatsService.STATS_CACHE)).thenReturn(statsCache);
        var outage = new DataAccessResourceFailureException("db"); // GlobalExceptionHandler answers 503
        when(statsCache.get(any(), ArgumentMatchers.<Callable<AppointmentStatsSnapshot>>any()))
                .thenThrow(new Cache.ValueRetrievalException(LocalDate.of(2026, 10, 12), () -> null, outage));

        assertSame(outage, assertThrows(DataAccessResourceFailureException.class, () -> service.getStatsCached()));
        verify(appointmentRepository, never()).getAppointmentStats(any());
    }

    @Test
    void missingCache_shouldBeTolerated() {
        when(cacheManager.getCache(anyString())).thenReturn(null);

        assertDoesNotThrow(() -> service.clearAvailabilityCache("Alex", DAY, DAY));
        assertDoesNotThrow(service::clearAllBusySlotsCache);
        assertDoesNotThrow(service::clearStatsCache);
    }
}
