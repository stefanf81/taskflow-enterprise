package com.example.taskflow.barber.internal;

import com.example.taskflow.barber.BarberTimeOff;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface BarberTimeOffRepository extends JpaRepository<BarberTimeOff, Long> {

    List<BarberTimeOff> findByBarberId(Long barberId);

    Optional<BarberTimeOff> findByIdAndBarberId(Long id, Long barberId);

    boolean existsByBarberIdAndStartDateAndEndDate(Long barberId, LocalDate startDate, LocalDate endDate);

    @Query(
            "SELECT t FROM BarberTimeOff t WHERE t.barber.id = :barberId AND :date >= t.startDate AND :date <= t.endDate")
    List<BarberTimeOff> findTimeOffForBarberOnDate(@Param("barberId") Long barberId, @Param("date") LocalDate date);

    /** Ids of the given barbers who have time off covering {@code date} (one query for any number of barbers). */
    @Query("SELECT DISTINCT t.barber.id FROM BarberTimeOff t "
            + "WHERE t.barber.id IN :barberIds AND :date >= t.startDate AND :date <= t.endDate")
    List<Long> findBarberIdsOnTimeOff(@Param("barberIds") Collection<Long> barberIds, @Param("date") LocalDate date);
}
