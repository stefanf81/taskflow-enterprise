package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

class BookingPropertiesTest {

    @Test
    void defaultsMatchTheDocumentedLimits() {
        BookingProperties defaults = BookingProperties.defaults();

        assertEquals(90, defaults.maxAdvanceDays());
        assertEquals(5, defaults.maxActivePerEmail());
    }

    @Test
    void invalidConfigurationFailsFast() {
        assertThrows(IllegalArgumentException.class, () -> new BookingProperties(0, 5, false));
        assertThrows(IllegalArgumentException.class, () -> new BookingProperties(90, 0, false));
    }
}
