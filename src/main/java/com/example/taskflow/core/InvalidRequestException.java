package com.example.taskflow.core;

/**
 * The caller asked for something the rules do not allow: answered 400 with this message, so write it
 * for the user. An {@link IllegalArgumentException} that is not this type comes from a library or a
 * bug; its text is logged and never sent.
 */
public class InvalidRequestException extends IllegalArgumentException {

    public InvalidRequestException(String message) {
        super(message);
    }

    public InvalidRequestException(String message, Throwable cause) {
        super(message, cause);
    }
}
