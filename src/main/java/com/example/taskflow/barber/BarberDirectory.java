package com.example.taskflow.barber;

import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Optional;

/**
 * The barber lookups the booking code needs: availability inputs and the booking row locks of
 * ADR-014. Reads only; the roster is changed through {@link BarberService} and the admin endpoints.
 * Every method runs in the caller's transaction, and the {@code ForBooking} methods take a shared
 * ({@code PESSIMISTIC_READ}) lock on the barber rows, which a roster, schedule or time-off change
 * excludes with its {@code PESSIMISTIC_WRITE} lock: call them inside the booking transaction.
 */
public interface BarberDirectory {

    Optional<Barber> findByName(String name);

    /** Every barber, lowest id first: the deterministic order "No Preference" assigns in. */
    List<Barber> findAllByOrderByIdAsc();

    Optional<Barber> findByNameForBooking(String name);

    Optional<Barber> findByIdForBooking(Long id);

    /** Every barber, locked, lowest id first. */
    List<Barber> findAllForBooking();

    /** Ids of the given barbers who have time off covering {@code date} (one query). */
    List<Long> findBarberIdsOnTimeOff(Collection<Long> barberIds, LocalDate date);

    /** The given barbers' shifts on one ISO weekday (at most one each), barber fetched (one query). */
    List<BarberSchedule> findForBarbersOnDay(Collection<Long> barberIds, Integer dayOfWeek);
}
