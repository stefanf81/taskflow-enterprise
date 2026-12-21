package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.Mockito.mock;

import com.example.taskflow.appointment.internal.AppointmentStatsSnapshot;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.cache.RedisCacheManager;
import org.springframework.data.redis.cache.RedisCacheWriter;

class AppointmentCacheConfigTest {

    private static byte[] utf8(String json) {
        return json.getBytes(StandardCharsets.UTF_8);
    }

    @Test
    void statsCacheHoldsTheStatsRecordAndTheTotalCountWithoutTypeIds() {
        var serialization = AppointmentCacheConfig.statsCache().getValueSerializationPair();
        AppointmentStatsSnapshot value =
                new AppointmentStatsSnapshot(new AppointmentStats(10, 4, 5, 1, 0, 0, 125.5), 682);

        ByteBuffer stored = serialization.write(value);

        assertFalse(StandardCharsets.UTF_8.decode(stored.duplicate()).toString().contains("@class"));
        assertEquals(value, serialization.read(stored));
    }

    /** Exact values the former generic Jackson 2 serializer stored (captured from it). */
    @Test
    void formerGenericEntriesAreReadOrMissedNeverMisread() {
        RedisCacheConfiguration busySlots = AppointmentCacheConfig.busySlotsCache();
        assertNull(busySlots
                .getValueSerializationPair()
                .read(ByteBuffer.wrap(utf8("[\"java.util.ImmutableCollections$List12\",[\"09:00\",\"10:00\"]]"))));
        assertNull(busySlots
                .getValueSerializationPair()
                .read(ByteBuffer.wrap(utf8("[\"java.util.ImmutableCollections$ListN\",[]]"))));
        assertEquals(
                List.of("09:00"), busySlots.getValueSerializationPair().read(ByteBuffer.wrap(utf8("[\"09:00\"]"))));
    }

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
    void registersEveryAppointmentCacheWithItsTtlAndNoNullValues() {
        RedisCacheManager.RedisCacheManagerBuilder builder = RedisCacheManager.builder(mock(RedisCacheWriter.class));
        new AppointmentCacheConfig().appointmentCaches().customize(builder);
        new BarberCacheConfig().barberCaches().customize(builder);

        Map<String, Duration> expected = Map.of(
                "barbers", Duration.ofMinutes(10),
                "publicBarbers", Duration.ofMinutes(10),
                "openingHours", Duration.ofMinutes(10),
                "busySlots", Duration.ofMinutes(2),
                "appointmentStats", Duration.ofMinutes(5));
        assertEquals(expected.keySet(), builder.getConfiguredCaches());
        expected.forEach((name, ttl) -> {
            RedisCacheConfiguration config =
                    builder.getCacheConfigurationFor(name).orElseThrow();
            assertEquals(ttl, config.getTtlFunction().getTimeToLive("key", "value"), name);
            assertFalse(config.getAllowCacheNullValues(), name);
        });
    }
}
