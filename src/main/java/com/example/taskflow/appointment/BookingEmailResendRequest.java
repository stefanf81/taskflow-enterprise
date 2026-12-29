package com.example.taskflow.appointment;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

record BookingEmailResendRequest(
        @NotBlank(message = "Email is required") @Size(max = 100, message = "Customer email must not exceed 100 characters.") @Email(message = "Email must be valid") String email) {}
