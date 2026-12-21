package com.example.taskflow.appointment;

import com.example.taskflow.core.cache.CacheConfig;
import java.time.Duration;
import org.springframework.boot.cache.autoconfigure.RedisCacheManagerBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.cache.RedisCacheConfiguration;

/**
 * The barber roster's Redis caches: typed values (see {@link CacheConfig}), applied when the cache
 * type is redis. Evicted after commit on {@link BarberRosterChangedEvent}
 * ({@link BarberCacheInvalidationListener}).
 */
@Configuration
class BarberCacheConfig {

    static final String BARBERS_CACHE = "barbers";
    static final String PUBLIC_BARBERS_CACHE = "publicBarbers";
    static final String OPENING_HOURS_CACHE = "openingHours";

    static RedisCacheConfiguration barbersCache() {
        return CacheConfig.listCache(Duration.ofMinutes(10), BarberResponse.class);
    }

    static RedisCacheConfiguration publicBarbersCache() {
        return CacheConfig.listCache(Duration.ofMinutes(10), PublicBarberResponse.class);
    }

    /** Changes only when a barber is added or a schedule changes (evicted then), like the barber lists. */
    static RedisCacheConfiguration openingHoursCache() {
        return CacheConfig.listCache(Duration.ofMinutes(10), OpeningHoursResponse.class);
    }

    @Bean
    RedisCacheManagerBuilderCustomizer barberCaches() {
        return builder -> builder.withCacheConfiguration(BARBERS_CACHE, barbersCache())
                .withCacheConfiguration(PUBLIC_BARBERS_CACHE, publicBarbersCache())
                .withCacheConfiguration(OPENING_HOURS_CACHE, openingHoursCache());
    }
}
