package com.example.taskflow.appointment;

import com.example.taskflow.core.LogSanitizer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.cache.interceptor.SimpleKey;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * Evicts the roster caches ({@link BarberCacheConfig}) after a roster or schedule change commits.
 * Each holds a single entry ({@link SimpleKey#EMPTY}); a failed eviction is logged and the TTL
 * bounds it (caches fail open).
 */
@Component
class BarberCacheInvalidationListener {
    private static final Logger log = LoggerFactory.getLogger(BarberCacheInvalidationListener.class);
    private final CacheManager caches;

    BarberCacheInvalidationListener(CacheManager caches) {
        this.caches = caches;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    void onRosterChanged(BarberRosterChangedEvent event) {
        evict(BarberCacheConfig.BARBERS_CACHE);
        evict(BarberCacheConfig.PUBLIC_BARBERS_CACHE);
        evict(BarberCacheConfig.OPENING_HOURS_CACHE);
    }

    private void evict(String name) {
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
