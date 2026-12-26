/**
 * Appointments, availability and the admin event stream (barbers, schedules and time off are the barber module). Other modules see AppointmentService (four cross-module methods), AppointmentDetails, AppointmentStatus and the status/cancellation events; the Appointment entity, repositories, controllers and the booking, lifecycle and query services stay internal.
 */
@ApplicationModule(allowedDependencies = {"auth", "barber", "catalog", "core", "core :: cache", "appointment.stream"})
package com.example.taskflow.appointment;

import org.springframework.modulith.ApplicationModule;
