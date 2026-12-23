package com.example.taskflow.barber;

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.cache.concurrent.ConcurrentMapCacheManager;
import org.springframework.cache.interceptor.SimpleKey;

class BarberCacheInvalidationListenerTest {

    /** Otherwise an admin's change of the opening hours shows only after the TTL. */
    @Test
    void aRosterChangeEvictsEveryRosterCacheAndNothingElse() {
        ConcurrentMapCacheManager caches = new ConcurrentMapCacheManager();
        List<String> roster = List.of(
                BarberCacheConfig.BARBERS_CACHE,
                BarberCacheConfig.PUBLIC_BARBERS_CACHE,
                BarberCacheConfig.OPENING_HOURS_CACHE);
        roster.forEach(name -> caches.getCache(name).put(SimpleKey.EMPTY, "old"));
        caches.getCache("services").put(SimpleKey.EMPTY, "kept");

        new BarberCacheInvalidationListener(caches).onRosterChanged(new BarberRosterChangedEvent());

        roster.forEach(name -> assertNull(caches.getCache(name).get(SimpleKey.EMPTY), name));
        assertNotNull(caches.getCache("services").get(SimpleKey.EMPTY));
    }
}
