package com.example.taskflow.appointment;

import java.time.Instant;

/** Requeues the original booking code in the challenge transaction, if eligible. */
public interface BookingEmailResender {
    boolean requeue(String email, Instant expiresAt);
}
