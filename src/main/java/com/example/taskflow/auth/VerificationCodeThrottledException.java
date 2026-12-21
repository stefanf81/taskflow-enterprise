package com.example.taskflow.auth;

import com.example.taskflow.core.DomainException;
import org.springframework.http.HttpStatus;

/** A new code was requested too soon after the last one. */
class VerificationCodeThrottledException extends DomainException {

    static final String MESSAGE = "A code was sent less than a minute ago. Check your inbox, or try again shortly.";

    VerificationCodeThrottledException() {
        super(HttpStatus.TOO_MANY_REQUESTS, MESSAGE);
    }
}
