package com.example.taskflow.appointment;

import java.time.Instant;

/** Requeues the original message without changing the booking challenge or its expiration. */
public record BookingEmailCodeResendRequestedEvent(String email, Instant expiresAt) {
    @Override
    public String toString() {
        return "BookingEmailCodeResendRequestedEvent[expiresAt=" + expiresAt + "]";
    }
}
