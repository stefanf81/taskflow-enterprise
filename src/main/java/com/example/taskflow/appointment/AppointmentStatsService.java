package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import com.example.taskflow.catalog.CatalogService;
import com.example.taskflow.core.LogSanitizer;
import com.example.taskflow.core.cache.CacheConfig;
import java.time.Clock;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.stereotype.Service;

/**
 * Dedicated service for appointment statistics and availability caching, kept apart from the
 * services that read and write appointments so the caching concerns stay isolated.
 *
 * <p><b>Eviction semantics:</b> cache eviction must be applied immediately and
 * not deferred. The production Redis cache uses Boot's default non-locking
 * {@code RedisCacheWriter}, whose {@code evict}/{@code clear} operations are
 * asynchronous with a reactive-capable connection factory (Lettuce). This class
 * therefore uses blocking deletes for specific keys and {@link Cache#invalidate()}
 * (a blocking scan+delete) rather than
 * {@code evict}/{@code clear} (unawaited {@code UNLINK}).
 */
@Service
class AppointmentStatsService {

    static final String BUSY_SLOTS_CACHE = "busySlots";
    static final String STATS_CACHE = "appointmentStats";
    /** Most dates whose keys are evicted selectively; a longer range invalidates the cache. */
    static final int MAX_DATES_EVICTED_BY_KEY = 7;

    private static final Logger log = LoggerFactory.getLogger(AppointmentStatsService.class);

    private final CacheManager cacheManager;
    private final Clock clock;
    private final CatalogService catalogService;
    private final AppointmentRepository appointmentRepository;
    private final BookingProperties bookingProperties;

    AppointmentStatsService(
            CacheManager cacheManager,
            Clock clock,
            CatalogService catalogService,
            AppointmentRepository appointmentRepository,
            BookingProperties bookingProperties) {
        this.cacheManager = cacheManager;
        this.clock = clock;
        this.catalogService = catalogService;
        this.appointmentRepository = appointmentRepository;
        this.bookingProperties = bookingProperties;
    }

    public AppointmentStatsSnapshot getStatsCached() {
        LocalDate today = LocalDate.now(clock);
        return cachedOrDirect(statsKey(today), () -> appointmentRepository.getAppointmentStats(today));
    }

    static String statsKey(LocalDate date) {
        // Keep the new value format away from per-date stats written by the previous version.
        return "snapshot:" + date;
    }

    public void clearStatsCache() {
        Cache cache = cacheManager.getCache(STATS_CACHE);
        if (cache != null) {
            cache.evictIfPresent(statsKey(LocalDate.now(clock)));
        }
    }

    /**
     * Reads through the stats cache. These are direct cache calls, which the {@code @Cacheable} error
     * handler does not cover: when the store itself fails (Redis down or hung) the value is computed
     * without the cache instead of failing the admin dashboard. A failing query still propagates.
     */
    private <T> T cachedOrDirect(Object key, Callable<T> loader) {
        Cache cache = cacheManager.getCache(STATS_CACHE);
        if (cache != null) {
            try {
                return cache.get(key, loader);
            } catch (Cache.ValueRetrievalException e) {
                // The query's own error, so a database outage is answered 503 and not 500.
                if (e.getCause() instanceof RuntimeException queryFailure) {
                    throw queryFailure;
                }
                throw e;
            } catch (RuntimeException e) {
                log.warn("Stats cache unavailable, computing without it: {}", LogSanitizer.safeMessage(e));
            }
        }
        try {
            return loader.call();
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * Evicts availability for one concrete barber and the "No Preference (First
     * Available)" aggregate on every date of an inclusive range. The aggregate spans every
     * barber, so any single-barber availability change makes it stale. The length-aware lists
     * ({@code <barber>-<date>-<minutes>}, one per duration in the catalog) go with them; if the catalog
     * cannot be read, their keys are unknown and the whole cache is cleared instead.
     *
     * <p>Only dates inside the booking window can have entries: busy slots of any other date are
     * answered without the cache ({@code AppointmentBookingService#busyOutsideBookingWindow}), so
     * the range is clamped to today .. today + {@code max-advance-days} first. More than
     * {@link #MAX_DATES_EVICTED_BY_KEY} remaining dates (a long time off) clear the whole cache
     * with one scan instead. Shorter ranges delete the affected keys in batches, with the
     * catalog's durations read once per call.
     */
    public void clearAvailabilityCache(String barberName, LocalDate firstDate, LocalDate lastDate) {
        Cache cache = cacheManager.getCache(BUSY_SLOTS_CACHE);
        if (cache == null) {
            return;
        }
        LocalDate today = LocalDate.now(clock);
        LocalDate lastBookable = today.plusDays(bookingProperties.maxAdvanceDays());
        LocalDate first = firstDate.isBefore(today) ? today : firstDate;
        LocalDate last = lastDate.isAfter(lastBookable) ? lastBookable : lastDate;
        if (last.isBefore(first)) {
            return;
        }
        if (ChronoUnit.DAYS.between(first, last) + 1 > MAX_DATES_EVICTED_BY_KEY) {
            cache.invalidate();
            return;
        }
        List<Integer> durations;
        try {
            durations = serviceDurations();
        } catch (RuntimeException e) {
            log.warn("Could not list service durations for availability eviction: {}", LogSanitizer.safeMessage(e));
            cache.invalidate();
            return;
        }
        List<String> keys = new ArrayList<>();
        for (LocalDate date = first; !date.isAfter(last); date = date.plusDays(1)) {
            addAvailabilityKeys(keys, barberName + "-" + date, durations);
            addAvailabilityKeys(keys, AppointmentBookingService.NO_PREFERENCE_BARBER + "-" + date, durations);
        }
        CacheConfig.evictKeys(cache, keys);
    }

    private static void addAvailabilityKeys(List<String> keys, String key, List<Integer> durations) {
        keys.add(key);
        for (int minutes : durations) {
            keys.add(key + "-" + minutes);
        }
    }

    /**
     * Distinct durations of the bookable services, resolved exactly as the busy-slots lookup does
     * ({@link BusySlotsService#durationOrDefault}): each has its own cached list.
     * Runs after a commit, with that transaction's connection still held: waiting here for a catalog
     * load that needs a connection stalled every booking of a cold start (BENCHMARKS.md §102).
     */
    private List<Integer> serviceDurations() {
        return catalogService.getAllServicesWithoutWaiting().stream()
                .map(service -> BusySlotsService.durationOrDefault(service.durationMinutes()))
                .distinct()
                .toList();
    }

    /**
     * Invalidates the entire availability cache. Used when the roster itself
     * changes, because the aggregate availability of every date is affected and
     * enumerating dates is not possible.
     */
    public void clearAllBusySlotsCache() {
        Cache cache = cacheManager.getCache(BUSY_SLOTS_CACHE);
        if (cache != null) {
            cache.invalidate();
        }
    }
}
