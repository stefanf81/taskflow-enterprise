package com.example.taskflow.core.cache;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.example.taskflow.appointment.BarberResponse;
import com.example.taskflow.appointment.PublicBarberResponse;
import com.example.taskflow.catalog.ServiceItemResponse;
import java.math.BigDecimal;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.cache.RedisCacheConfiguration;

/**
 * Round-trips the cached DTOs through the typed serializers every feature cache uses
 * ({@link CacheConfig#listCache}), and checks that the defaults of an unregistered cache refuse values.
 */
class CacheRedisSerializationTest {

    @SuppressWarnings("unchecked")
    private static <T> T read(RedisCacheConfiguration config, byte[] bytes) {
        return (T) config.getValueSerializationPair().read(ByteBuffer.wrap(bytes));
    }

    private static byte[] write(RedisCacheConfiguration config, Object value) {
        ByteBuffer buffer = config.getValueSerializationPair().write(value);
        byte[] bytes = new byte[buffer.remaining()];
        buffer.get(bytes);
        return bytes;
    }

    @Test
    void typedListCacheRoundTripsWithoutTypeIds() {
        RedisCacheConfiguration services = CacheConfig.listCache(Duration.ofMinutes(10), ServiceItemResponse.class);
        List<ServiceItemResponse> original =
                List.of(new ServiceItemResponse(1L, "Cut", new BigDecimal("25.00"), 30, "hair", "desc"));

        byte[] bytes = write(services, original);
        String json = new String(bytes, StandardCharsets.UTF_8);

        assertFalse(json.contains("@class") || json.contains("java."), json);
        List<ServiceItemResponse> back = read(services, bytes);
        assertEquals(original, back);
        assertEquals("25.00", back.get(0).price().toPlainString(), "scale kept");
        assertEquals(Duration.ofMinutes(10), services.getTtlFunction().getTimeToLive("k", original));
        assertFalse(services.getAllowCacheNullValues());
    }

    @Test
    void typedStringListRoundTrips() {
        RedisCacheConfiguration slots = CacheConfig.listCache(Duration.ofMinutes(2), String.class);
        assertEquals(List.of("09:00", "10:00"), read(slots, write(slots, List.of("09:00", "10:00"))));
        assertEquals(List.of(), read(slots, write(slots, List.of())));
    }

    /**
     * Entries written by the former generic Jackson 2 serializer (type ids, kept here as literal JSON)
     * are misses (reloaded and overwritten), not errors.
     */
    @Test
    void entriesInTheFormerGenericFormatReadAsMisses() {
        RedisCacheConfiguration services = CacheConfig.listCache(Duration.ofMinutes(10), ServiceItemResponse.class);
        RedisCacheConfiguration barbers = CacheConfig.listCache(Duration.ofMinutes(10), BarberResponse.class);
        RedisCacheConfiguration slots = CacheConfig.listCache(Duration.ofMinutes(2), String.class);

        assertNull(read(
                services,
                bytes("[\"java.util.ImmutableCollections$List12\",[{\"@class\":"
                        + "\"com.example.taskflow.catalog.ServiceItemResponse\",\"id\":1,\"name\":\"Cut\","
                        + "\"price\":[\"java.math.BigDecimal\",10],\"durationMinutes\":30}]]")));
        assertNull(read(
                barbers,
                bytes("[\"java.util.ArrayList\",[{\"@class\":"
                        + "\"com.example.taskflow.appointment.BarberResponse\",\"id\":1,\"name\":\"A\"}]]")));
        assertNull(read(slots, bytes("[\"java.util.ImmutableCollections$List12\",[\"09:00\",\"10:00\"]]")));
        assertNull(read(slots, bytes("[\"java.util.ImmutableCollections$ListN\",[]]")));
        assertNull(read(slots, bytes("not json")));
    }

    /** A type id in the stored JSON cannot make the typed reader instantiate another class. */
    @Test
    void storedTypeIdsCannotSelectTheClass() {
        RedisCacheConfiguration services = CacheConfig.listCache(Duration.ofMinutes(10), ServiceItemResponse.class);
        Object back = read(services, bytes("[[\"java.util.HashMap\",{}]]"));
        assertNull(back);
    }

    @Test
    void typedListsOfEveryCachedDtoRoundTrip() {
        RedisCacheConfiguration barbers = CacheConfig.listCache(Duration.ofMinutes(10), BarberResponse.class);
        RedisCacheConfiguration publicBarbers =
                CacheConfig.listCache(Duration.ofMinutes(10), PublicBarberResponse.class);
        List<BarberResponse> staff = List.of(
                new BarberResponse(1L, "Barber A", "a@example.com", "555-1"),
                new BarberResponse(2L, "Barber B", "b@example.com", "555-2"));
        List<PublicBarberResponse> roster = List.of(new PublicBarberResponse(1L, "Barber A"));

        assertEquals(staff, read(barbers, write(barbers, staff)));
        assertEquals(roster, read(publicBarbers, write(publicBarbers, roster)));
        assertEquals(List.of(), read(barbers, write(barbers, List.of())));
    }

    /** The defaults refuse values: an unregistered cache fails loudly instead of choosing a format. */
    @Test
    void theDefaultConfigurationRefusesToSerialize() {
        RedisCacheConfiguration defaults = new CacheConfig().cacheConfiguration();
        assertThrows(IllegalStateException.class, () -> write(defaults, List.of("09:00")));
        assertThrows(IllegalStateException.class, () -> read(defaults, bytes("[]")));
    }

    private static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }
}
