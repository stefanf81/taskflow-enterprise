package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/** The app.booking.* property names are bound from the environment / application.properties. */
@SpringBootTest(
        properties = {
            "app.rate-limit.enabled=false",
            "app.booking.max-advance-days=30",
            "app.booking.max-active-per-email=2"
        })
class BookingPropertiesBindingTest {

    @Autowired
    private BookingProperties properties;

    @Test
    void propertiesAreBoundFromTheEnvironment() {
        assertEquals(30, properties.maxAdvanceDays());
        assertEquals(2, properties.maxActivePerEmail());
    }
}
