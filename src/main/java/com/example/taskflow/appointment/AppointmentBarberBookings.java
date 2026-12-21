package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.barber.BarberBookings;
import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.List;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** The appointment side of {@link BarberBookings}. */
@Component
class AppointmentBarberBookings implements BarberBookings {

    private final AppointmentRepository appointments;
    private final Clock clock;

    AppointmentBarberBookings(AppointmentRepository appointments, Clock clock) {
        this.appointments = appointments;
        this.clock = clock;
    }

    @Override
    @Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
    public List<BookedSlot> upcoming(String barberName, LocalDate from, LocalDate to) {
        LocalDateTime now = LocalDateTime.now(clock);
        LocalDate start = from.isBefore(now.toLocalDate()) ? now.toLocalDate() : from;
        if (to.isBefore(start)) {
            return List.of();
        }
        return appointments.findActiveForBarberInRange(barberName, start, to).stream()
                .filter(appointment -> LocalDateTime.of(
                                appointment.getBookingDate(), LocalTime.parse(appointment.getBookingTime()))
                        .isAfter(now))
                .map(appointment -> new BookedSlot(
                        appointment.getId(),
                        appointment.getVersion(),
                        appointment.getBookingDate(),
                        LocalTime.parse(appointment.getBookingTime()),
                        appointment.getBookingEndTime()))
                .toList();
    }
}
