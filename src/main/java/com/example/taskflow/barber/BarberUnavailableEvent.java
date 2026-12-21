package com.example.taskflow.barber;

import java.util.List;

/**
 * A barber can no longer take these bookings (time off, or weekly hours that no longer cover
 * them). Published by the barber code inside its transaction, while it holds the barber's row
 * lock; {@code BarberUnavailabilityListener} (appointment module) cancels the bookings synchronously in that same
 * transaction, so the schedule change and the cancellations commit or roll back together.
 */
public record BarberUnavailableEvent(List<Long> appointmentIds) {

    public BarberUnavailableEvent {
        appointmentIds = List.copyOf(appointmentIds);
    }
}
