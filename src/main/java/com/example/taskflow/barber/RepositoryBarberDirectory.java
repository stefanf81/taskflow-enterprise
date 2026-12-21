package com.example.taskflow.barber;

import com.example.taskflow.barber.internal.BarberRepository;
import com.example.taskflow.barber.internal.BarberScheduleRepository;
import com.example.taskflow.barber.internal.BarberTimeOffRepository;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Component;

/** {@link BarberDirectory} over the repositories: one repository call each, no transaction of its own. */
@Component
class RepositoryBarberDirectory implements BarberDirectory {

    private final BarberRepository barbers;
    private final BarberScheduleRepository schedules;
    private final BarberTimeOffRepository timeOff;

    RepositoryBarberDirectory(
            BarberRepository barbers, BarberScheduleRepository schedules, BarberTimeOffRepository timeOff) {
        this.barbers = barbers;
        this.schedules = schedules;
        this.timeOff = timeOff;
    }

    @Override
    public Optional<Barber> findByName(String name) {
        return barbers.findByName(name);
    }

    @Override
    public List<Barber> findAllByOrderByIdAsc() {
        return barbers.findAllByOrderByIdAsc();
    }

    @Override
    public Optional<Barber> findByNameForBooking(String name) {
        return barbers.findByNameForBooking(name);
    }

    @Override
    public Optional<Barber> findByIdForBooking(Long id) {
        return barbers.findByIdForBooking(id);
    }

    @Override
    public List<Barber> findAllForBooking() {
        return barbers.findAllForBooking();
    }

    @Override
    public List<Long> findBarberIdsOnTimeOff(Collection<Long> barberIds, LocalDate date) {
        return timeOff.findBarberIdsOnTimeOff(barberIds, date);
    }

    @Override
    public List<BarberSchedule> findForBarbersOnDay(Collection<Long> barberIds, Integer dayOfWeek) {
        return schedules.findForBarbersOnDay(barberIds, dayOfWeek);
    }
}
