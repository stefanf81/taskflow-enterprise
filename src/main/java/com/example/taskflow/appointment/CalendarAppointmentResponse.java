package com.example.taskflow.appointment;

import com.fasterxml.jackson.annotation.JsonFormat;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;
import java.time.LocalTime;

/** A slot-holding booking and the fields displayed in the owner's calendar and detail panel. */
public record CalendarAppointmentResponse(
        Long id,
        String customerName,
        String customerEmail,
        String customerPhone,
        String barberName,
        LocalDate bookingDate,
        String bookingTime,

        /** End of the booked interval, from the service's length when it was booked. */
        @JsonFormat(pattern = "HH:mm") @Schema(implementation = String.class, example = "11:30")
        LocalTime bookingEndTime,

        String serviceType,

        @Schema(
                implementation = String.class,
                allowableValues = {"PENDING", "APPROVED"})
        AppointmentStatus status) {}
