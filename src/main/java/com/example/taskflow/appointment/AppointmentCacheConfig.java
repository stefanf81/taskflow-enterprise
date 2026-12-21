package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import com.example.taskflow.core.cache.CacheConfig;
import java.time.Duration;
import org.springframework.boot.cache.autoconfigure.RedisCacheManagerBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.cache.RedisCacheConfiguration;

/**
 * The appointment module's Redis caches: typed values (see {@link CacheConfig}), applied when the cache type is redis.
 * The barber lists and opening hours are {@code BarberCacheConfig} (barber module).
 */
@Configuration
class AppointmentCacheConfig {

    static RedisCacheConfiguration busySlotsCache() {
        return CacheConfig.listCache(Duration.ofMinutes(2), String.class);
    }

    static RedisCacheConfiguration statsCache() {
        return CacheConfig.cache(
                Duration.ofMinutes(5), CacheConfig.typedValueSerializer(AppointmentStatsSnapshot.class));
    }

    @Bean
    RedisCacheManagerBuilderCustomizer appointmentCaches() {
        return builder -> builder.withCacheConfiguration(AppointmentStatsService.BUSY_SLOTS_CACHE, busySlotsCache())
                .withCacheConfiguration(AppointmentStatsService.STATS_CACHE, statsCache());
    }
}
