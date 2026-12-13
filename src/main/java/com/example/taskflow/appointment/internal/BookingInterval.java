package com.example.taskflow.appointment.internal;

import java.time.LocalTime;

/** The fields needed to check whether a booking occupies a slot. */
public record BookingInterval(Long id, String barberName, String bookingTime, LocalTime bookingEndTime) {}
