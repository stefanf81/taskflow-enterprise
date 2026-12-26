package com.example.taskflow.appointment;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Booking policy, bound from {@code app.booking.*}.
 *
 * <ul>
 *   <li>{@code max-advance-days} (default 90): how far ahead a booking may be made.</li>
 *   <li>{@code max-active-per-email} (default 5): PENDING/APPROVED bookings that have not
 *       started yet one e-mail address may hold at the same time.</li>
 * </ul>
 *
 * <p>The new-barber schedule ({@code app.booking.default-*}) is {@code BarberProperties} in the barber module.
 */
@ConfigurationProperties(prefix = "app.booking")
record BookingProperties(
        @DefaultValue("90") int maxAdvanceDays,
        @DefaultValue("5") int maxActivePerEmail,
        @DefaultValue("false") boolean requireEmailVerification) {

    public BookingProperties {
        if (maxAdvanceDays < 1) {
            throw new IllegalArgumentException("app.booking.max-advance-days must be at least 1");
        }
        if (maxActivePerEmail < 1) {
            throw new IllegalArgumentException("app.booking.max-active-per-email must be at least 1");
        }
    }

    /** The built-in defaults (also what the tests use). */
    public static BookingProperties defaults() {
        return new BookingProperties(90, 5, false);
    }
}
