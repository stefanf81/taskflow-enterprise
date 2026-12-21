package com.example.taskflow.barber;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;

class BarberPropertiesTest {

    @Test
    void defaultsMatchTheSeededBarbers() {
        BarberProperties defaults = BarberProperties.defaults();

        assertEquals(LocalTime.of(9, 0), defaults.shiftStart());
        assertEquals(LocalTime.of(17, 0), defaults.shiftEnd());
        assertEquals(List.of(1, 2, 3, 4, 5, 6), defaults.defaultWorkingDays());
    }

    /** The keys deployments already set stay under app.booking.* (ADR-022 Follow-up 4). */
    @Test
    void bindsTheAppBookingDefaultKeys() {
        Binder binder = new Binder(new MapConfigurationPropertySource(Map.of(
                "app.booking.max-advance-days", "30",
                "app.booking.default-shift-start", "10:00",
                "app.booking.default-shift-end", "15:30",
                "app.booking.default-working-days", "2,4")));

        BarberProperties bound =
                binder.bind("app.booking", BarberProperties.class).get();

        assertEquals(LocalTime.of(10, 0), bound.shiftStart());
        assertEquals(LocalTime.of(15, 30), bound.shiftEnd());
        assertEquals(List.of(2, 4), bound.defaultWorkingDays());
    }

    @Test
    void invalidConfigurationFailsFast() {
        assertThrows(IllegalArgumentException.class, () -> new BarberProperties("17:00", "09:00", List.of(1)));
        assertThrows(RuntimeException.class, () -> new BarberProperties("9am", "17:00", List.of(1)));
        assertThrows(RuntimeException.class, () -> new BarberProperties("09:00", "17:00", List.of(0)));
        assertThrows(RuntimeException.class, () -> new BarberProperties("09:00", "17:00", List.of(8)));
    }
}
