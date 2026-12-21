package com.example.taskflow.barber;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.cache.RedisCacheManager;
import org.springframework.data.redis.cache.RedisCacheWriter;

class BarberCacheConfigTest {

    @Test
    void openingHoursRoundTripWithoutTypeIds() {
        RedisCacheConfiguration openingHours = BarberCacheConfig.openingHoursCache();
        List<OpeningHoursResponse> value = List.of(new OpeningHoursResponse(1, "09:00", "17:00"));

        ByteBuffer stored = openingHours.getValueSerializationPair().write(value);
        String json = StandardCharsets.UTF_8.decode(stored.duplicate()).toString();

        assertFalse(json.contains("@class"), json);
        assertEquals(value, openingHours.getValueSerializationPair().read(stored));
    }

    @Test
    void registersEveryRosterCacheWithItsTtlAndNoNullValues() {
        RedisCacheManager.RedisCacheManagerBuilder builder = RedisCacheManager.builder(mock(RedisCacheWriter.class));
        new BarberCacheConfig().barberCaches().customize(builder);

        Map<String, Duration> expected = Map.of(
                "barbers", Duration.ofMinutes(10),
                "publicBarbers", Duration.ofMinutes(10),
                "openingHours", Duration.ofMinutes(10));
        assertEquals(expected.keySet(), builder.getConfiguredCaches());
        expected.forEach((name, ttl) -> {
            RedisCacheConfiguration config =
                    builder.getCacheConfigurationFor(name).orElseThrow();
            assertEquals(ttl, config.getTtlFunction().getTimeToLive("key", "value"), name);
            assertFalse(config.getAllowCacheNullValues(), name);
        });
    }
}
