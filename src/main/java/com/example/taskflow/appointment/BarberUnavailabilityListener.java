package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.appointment.stream.AppointmentAdminEvent;
import com.example.taskflow.barber.BarberUnavailableEvent;
import java.util.Comparator;
import java.util.List;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Cancels the bookings a barber can no longer take ({@link BarberUnavailableEvent}). Synchronous
 * and {@link Propagation#MANDATORY}: it runs in the barber change's transaction, under the barber
 * row lock that excludes new bookings, reschedules and approvals, and refuses to run without one,
 * so the change and the cancellations always commit together.
 */
@Component
class BarberUnavailabilityListener {

    private final AppointmentRepository appointments;
    private final AppointmentChangePublisher changes;

    BarberUnavailabilityListener(AppointmentRepository appointments, AppointmentChangePublisher changes) {
        this.appointments = appointments;
        this.changes = changes;
    }

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    void onBarberUnavailable(BarberUnavailableEvent event) {
        if (event.appointmentIds().isEmpty()) {
            return;
        }
        // The rows were read moments ago in this transaction, so these are the managed instances.
        List<Appointment> affected = appointments.findAllById(event.appointmentIds()).stream()
                .sorted(Comparator.comparingInt(a -> event.appointmentIds().indexOf(a.getId())))
                .toList();
        if (affected.size() != event.appointmentIds().size()) {
            throw new IllegalStateException("A booking to cancel for an unavailable barber no longer exists.");
        }
        for (Appointment appointment : affected) {
            appointment.setStatus(AppointmentStatus.CANCELLED);
        }
        // Flush the updates together before notifying the outbox and review listeners.
        appointments.flush();
        changes.statsChanged();
        for (Appointment appointment : affected) {
            changes.cancelled(appointment, AppointmentCancelledEvent.CancelledBy.BARBER_UNAVAILABLE);
            changes.adminEvent(AppointmentAdminEvent.Type.UPDATED, appointment.getId());
        }
    }
}
