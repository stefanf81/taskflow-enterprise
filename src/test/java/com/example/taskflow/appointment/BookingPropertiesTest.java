package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.Test;

class BookingPropertiesTest {

    @Test
    void defaultsMatchTheSeededBarbersAndTheDocumentedLimits() {
        BookingProperties defaults = BookingProperties.defaults();

        assertEquals(90, defaults.maxAdvanceDays());
        assertEquals(5, defaults.maxActivePerEmail());

        BarberProperties barber = BarberProperties.defaults();
        assertEquals(LocalTime.of(9, 0), barber.shiftStart());
        assertEquals(LocalTime.of(17, 0), barber.shiftEnd());
        assertEquals(List.of(1, 2, 3, 4, 5, 6), barber.defaultWorkingDays());
    }

    @Test
    void invalidConfigurationFailsFast() {
        assertThrows(IllegalArgumentException.class, () -> new BookingProperties(0, 5));
        assertThrows(IllegalArgumentException.class, () -> new BookingProperties(90, 0));
        assertThrows(IllegalArgumentException.class, () -> new BarberProperties("17:00", "09:00", List.of(1)));
        assertThrows(RuntimeException.class, () -> new BarberProperties("9am", "17:00", List.of(1)));
        assertThrows(RuntimeException.class, () -> new BarberProperties("09:00", "17:00", List.of(0)));
        assertThrows(RuntimeException.class, () -> new BarberProperties("09:00", "17:00", List.of(8)));
    }
}
