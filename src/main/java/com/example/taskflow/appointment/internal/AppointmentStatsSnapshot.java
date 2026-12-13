package com.example.taskflow.appointment.internal;

import com.example.taskflow.appointment.AppointmentStats;

/** Dashboard counters and the pagination total, which also includes cancelled bookings. */
public record AppointmentStatsSnapshot(AppointmentStats stats, long rowCount) {}
