package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import com.example.taskflow.core.cache.CacheConfig;
import java.time.Duration;
import org.springframework.boot.cache.autoconfigure.RedisCacheManagerBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.cache.RedisCacheConfiguration;

/** The appointment module's Redis caches: typed values (see {@link CacheConfig}), applied when the cache type is redis. */
@Configuration
class AppointmentCacheConfig {

    static final String BARBERS_CACHE = "barbers";
    static final String PUBLIC_BARBERS_CACHE = "publicBarbers";
    static final String OPENING_HOURS_CACHE = "openingHours";

    static RedisCacheConfiguration barbersCache() {
        return CacheConfig.listCache(Duration.ofMinutes(10), BarberResponse.class);
    }

    static RedisCacheConfiguration publicBarbersCache() {
        return CacheConfig.listCache(Duration.ofMinutes(10), PublicBarberResponse.class);
    }

    /** Changes only when a barber is added (evicted then), like the barber lists. */
    static RedisCacheConfiguration openingHoursCache() {
        return CacheConfig.listCache(Duration.ofMinutes(10), OpeningHoursResponse.class);
    }

    static RedisCacheConfiguration busySlotsCache() {
        return CacheConfig.listCache(Duration.ofMinutes(2), String.class);
    }

    static RedisCacheConfiguration statsCache() {
        return CacheConfig.cache(
                Duration.ofMinutes(5), CacheConfig.typedValueSerializer(AppointmentStatsSnapshot.class));
    }

    @Bean
    RedisCacheManagerBuilderCustomizer appointmentCaches() {
        return builder -> builder.withCacheConfiguration(BARBERS_CACHE, barbersCache())
                .withCacheConfiguration(PUBLIC_BARBERS_CACHE, publicBarbersCache())
                .withCacheConfiguration(OPENING_HOURS_CACHE, openingHoursCache())
                .withCacheConfiguration(AppointmentStatsService.BUSY_SLOTS_CACHE, busySlotsCache())
                .withCacheConfiguration(AppointmentStatsService.STATS_CACHE, statsCache());
    }
}
