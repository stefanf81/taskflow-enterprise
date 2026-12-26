package com.example.taskflow.appointment;

import com.example.taskflow.core.DomainException;
import org.springframework.http.HttpStatus;

class BookingEmailVerificationRequiredException extends DomainException {
    BookingEmailVerificationRequiredException() {
        super(HttpStatus.PRECONDITION_REQUIRED, "Check your inbox for the booking code and enter it to continue.");
    }
}
