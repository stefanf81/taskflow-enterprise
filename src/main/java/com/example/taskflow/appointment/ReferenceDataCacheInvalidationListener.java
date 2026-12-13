package com.example.taskflow.appointment;

import com.example.taskflow.catalog.CatalogChangedEvent;
import com.example.taskflow.core.LogSanitizer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.cache.interceptor.SimpleKey;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

@Component
class ReferenceDataCacheInvalidationListener {
    private static final Logger log = LoggerFactory.getLogger(ReferenceDataCacheInvalidationListener.class);
    private final CacheManager caches;

    ReferenceDataCacheInvalidationListener(CacheManager caches) {
        this.caches = caches;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    void onRosterChanged(BarberRosterChangedEvent event) {
        evictRosterEntry(AppointmentCacheConfig.BARBERS_CACHE);
        evictRosterEntry(AppointmentCacheConfig.PUBLIC_BARBERS_CACHE);
        evictRosterEntry(AppointmentCacheConfig.OPENING_HOURS_CACHE);
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    void onCatalogChanged(CatalogChangedEvent event) {
        if (event.availabilityChanged()) {
            // Include durations temporarily absent from the active catalog. Otherwise an old key
            // can survive a booking change and become visible again when that duration returns.
            try {
                Cache cache = caches.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE);
                if (cache != null) {
                    cache.invalidate();
                }
            } catch (RuntimeException e) {
                log.warn("Busy slots cache invalidation failed: {}", LogSanitizer.safeMessage(e));
            }
        }
    }

    private void evictRosterEntry(String name) {
        try {
            Cache cache = caches.getCache(name);
            if (cache != null) {
                cache.evictIfPresent(SimpleKey.EMPTY);
            }
        } catch (RuntimeException e) {
            log.warn("{} cache eviction failed: {}", name, LogSanitizer.safeMessage(e));
        }
    }
}
