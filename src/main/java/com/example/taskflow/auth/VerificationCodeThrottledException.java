package com.example.taskflow.auth;

import com.example.taskflow.core.DomainException;
import org.springframework.http.HttpStatus;

/** No new code now: one was just sent, or the address has had its codes for the day. */
class VerificationCodeThrottledException extends DomainException {

    static final String TOO_SOON = "A code was sent less than a minute ago. Check your inbox, or try again shortly.";
    static final String DAILY_LIMIT = "No more codes can be sent to this address today. Please try again tomorrow.";

    VerificationCodeThrottledException(String message) {
        super(HttpStatus.TOO_MANY_REQUESTS, message);
    }
}
