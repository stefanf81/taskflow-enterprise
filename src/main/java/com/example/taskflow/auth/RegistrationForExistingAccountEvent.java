package com.example.taskflow.auth;

/**
 * Published when someone registers with an address that already has an account. Registration
 * answers exactly as for a new address, so the account's owner is told by e-mail instead: they
 * learn that someone used their address, and a customer who forgot they had an account learns to
 * sign in. Part of the auth module's API, like {@link AccountTokensRevokedEvent}.
 *
 * @param email the existing account's address, as stored
 */
public record RegistrationForExistingAccountEvent(String email) {}
