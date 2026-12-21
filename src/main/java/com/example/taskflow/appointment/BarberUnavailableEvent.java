package com.example.taskflow.appointment;

import java.util.List;

/**
 * A barber can no longer take these bookings (time off, or weekly hours that no longer cover
 * them). Published by the barber code inside its transaction, while it holds the barber's row
 * lock; {@link BarberUnavailabilityListener} cancels the bookings synchronously in that same
 * transaction, so the schedule change and the cancellations commit or roll back together.
 */
record BarberUnavailableEvent(List<Long> appointmentIds) {

    BarberUnavailableEvent {
        appointmentIds = List.copyOf(appointmentIds);
    }
}
