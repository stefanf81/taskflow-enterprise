/**
 * The barber roster: barbers, their weekly hours and time off, the shop's opening hours derived from
 * them, and their admin and public endpoints (ADR-022 Follow-up 4).
 *
 * <p>API for the appointment module: the {@link com.example.taskflow.barber.Barber} entity (the
 * appointment row references it), {@link com.example.taskflow.barber.BarberDirectory} for the
 * lookups and booking locks, {@link com.example.taskflow.barber.AvailabilityChangedEvent}, and the
 * {@link com.example.taskflow.barber.BarberBookings} port with
 * {@link com.example.taskflow.barber.BarberUnavailableEvent}, which the appointment module
 * implements and handles so this module never depends on it.
 */
@ApplicationModule(allowedDependencies = {"core", "core :: cache"})
package com.example.taskflow.barber;

import org.springframework.modulith.ApplicationModule;
