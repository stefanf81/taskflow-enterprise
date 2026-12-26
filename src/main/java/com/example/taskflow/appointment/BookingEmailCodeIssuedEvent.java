package com.example.taskflow.appointment;

import java.time.Instant;

/** Published in the transaction that creates a guest booking email challenge. */
public record BookingEmailCodeIssuedEvent(String email, String code, Instant expiresAt) {
    @Override
    public String toString() {
        return "BookingEmailCodeIssuedEvent[expiresAt=" + expiresAt + "]";
    }
}
