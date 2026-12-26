package com.example.taskflow.auth;

import org.jspecify.annotations.Nullable;

/**
 * A verification code was issued for an account's address and must be e-mailed to it (ADR-025).
 * Published inside the transaction that stored the code's hash; the notification module writes the
 * message to its outbox in that transaction. Part of the auth module's API, like
 * {@link RegistrationForExistingAccountEvent}.
 *
 * @param email the account's address, as stored
 * @param code the 6 digits (only ever in this event and the e-mail, never stored by this module)
 * @param validMinutes how long the code stays valid
 */
public record EmailVerificationCodeIssuedEvent(
        String email,
        String code,
        long validMinutes,
        @Nullable String recoveryCode) {

    @Override
    public String toString() {
        // Records print every component; keep the code out of any log that prints the event.
        return "EmailVerificationCodeIssuedEvent[validMinutes=" + validMinutes + "]";
    }
}
