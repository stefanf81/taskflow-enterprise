package com.example.taskflow.appointment.internal;

import com.example.taskflow.appointment.AppointmentStatus;

/**
 * One row of {@link AppointmentRepository#countPerStatus}: the appointments with {@code status}, and
 * how many of them are dated before the given day.
 */
public record StatusCount(AppointmentStatus status, long count, long before) {}
