package com.example.taskflow.appointment;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;

/** A slot-holding booking and the fields displayed in the owner's calendar and detail panel. */
public record CalendarAppointmentResponse(
        Long id,
        String customerName,
        String customerEmail,
        String customerPhone,
        String barberName,
        LocalDate bookingDate,
        String bookingTime,
        String serviceType,

        @Schema(
                implementation = String.class,
                allowableValues = {"PENDING", "APPROVED"})
        AppointmentStatus status) {}
