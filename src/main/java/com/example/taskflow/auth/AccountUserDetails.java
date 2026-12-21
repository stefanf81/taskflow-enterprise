package com.example.taskflow.auth;

import java.util.List;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.userdetails.User;

/**
 * The account a login's password was checked against, with its token version at that moment.
 * {@link RefreshSessionService#create} refuses to open a session when the version has moved on: the
 * password was replaced (or every session revoked) while the login was being checked.
 */
final class AccountUserDetails extends User {

    private final int tokenVersion;

    AccountUserDetails(AppUser account) {
        super(account.getEmail(), account.getPasswordHash(), List.of(new SimpleGrantedAuthority(account.getRole())));
        this.tokenVersion = account.getTokenVersion();
    }

    int tokenVersion() {
        return tokenVersion;
    }
}
