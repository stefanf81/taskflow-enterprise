package com.example.taskflow.barber;

import java.time.DayOfWeek;
import java.time.LocalTime;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * The schedule given to a newly created barber, matching the seeded barbers:
 * {@code default-shift-start} / {@code default-shift-end} (default 09:00 / 17:00) and
 * {@code default-working-days} (ISO weekday numbers, default 1-6 = Mon-Sat).
 *
 * <p>The keys stay under {@code app.booking.*}, where deployments already set them; only the
 * barber code reads them, so they are bound apart from the appointment module's {@code BookingProperties} (ADR-022).
 */
@ConfigurationProperties(prefix = "app.booking")
record BarberProperties(
        @DefaultValue("09:00") String defaultShiftStart,
        @DefaultValue("17:00") String defaultShiftEnd,
        @DefaultValue({"1", "2", "3", "4", "5", "6"}) List<Integer> defaultWorkingDays) {

    BarberProperties {
        LocalTime start = LocalTime.parse(defaultShiftStart.trim());
        LocalTime end = LocalTime.parse(defaultShiftEnd.trim());
        if (!end.isAfter(start)) {
            throw new IllegalArgumentException("app.booking.default-shift-end must be after default-shift-start");
        }
        defaultWorkingDays = List.copyOf(defaultWorkingDays);
        for (Integer day : defaultWorkingDays) {
            DayOfWeek.of(day); // rejects anything outside 1..7
        }
    }

    /** The built-in defaults (also what the tests use). */
    static BarberProperties defaults() {
        return new BarberProperties("09:00", "17:00", List.of(1, 2, 3, 4, 5, 6));
    }

    LocalTime shiftStart() {
        return LocalTime.parse(defaultShiftStart.trim());
    }

    LocalTime shiftEnd() {
        return LocalTime.parse(defaultShiftEnd.trim());
    }
}
