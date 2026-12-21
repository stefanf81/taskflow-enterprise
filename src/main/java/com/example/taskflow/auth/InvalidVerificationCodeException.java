package com.example.taskflow.auth;

import com.example.taskflow.core.DomainException;
import org.springframework.http.HttpStatus;

/** The code is wrong, expired, used up or missing: one answer for all, so it reveals nothing. */
class InvalidVerificationCodeException extends DomainException {

    static final String MESSAGE = "The code is not valid. Check it, or request a new one.";

    InvalidVerificationCodeException() {
        super(HttpStatus.BAD_REQUEST, MESSAGE);
    }
}
