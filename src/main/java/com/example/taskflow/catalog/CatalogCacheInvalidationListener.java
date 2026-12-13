package com.example.taskflow.catalog;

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
class CatalogCacheInvalidationListener {
    private static final Logger log = LoggerFactory.getLogger(CatalogCacheInvalidationListener.class);
    private final CacheManager caches;

    CatalogCacheInvalidationListener(CacheManager caches) {
        this.caches = caches;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    void onCatalogChanged(CatalogChangedEvent event) {
        evict(CatalogCacheConfig.SERVICES_CACHE);
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    void onRetailProductsChanged(RetailProductsChangedEvent event) {
        evict(CatalogCacheConfig.PRODUCTS_CACHE);
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    void onAnnouncementChanged(AnnouncementChangedEvent event) {
        evict(CatalogCacheConfig.ANNOUNCEMENT_CACHE);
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
