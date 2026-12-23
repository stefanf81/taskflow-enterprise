package com.example.taskflow.auth;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.example.taskflow.auth.internal.UserRepository;
import com.example.taskflow.testsupport.MutableTestClock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.security.oauth2.jwt.Jwt;

/** https://github.com/stefanf81/taskflow-enterprise/issues/218: tokens follow their account. */
class AccountTokenCheckTest {

    private static final Instant NOW = Instant.parse("2026-11-04T10:00:00Z");

    private final UserRepository users = mock(UserRepository.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final MutableTestClock clock = new MutableTestClock(NOW);
    private AccountTokenCheck check;

    @BeforeEach
    void setUp() {
        check = new AccountTokenCheck(users, events, clock);
    }

    private void account(String email, int version, String role) {
        when(users.findTokenState(email)).thenReturn(Optional.of(state(version, role, null)));
    }

    private static UserRepository.TokenState state(int version, String role, java.time.Instant verifiedAt) {
        return new UserRepository.TokenState() {
            @Override
            public java.time.Instant getEmailVerifiedAt() {
                return verifiedAt;
            }

            @Override
            public int getTokenVersion() {
                return version;
            }

            @Override
            public String getRole() {
                return role;
            }
        };
    }

    private static Jwt token(String subject, String scope, Integer version) {
        Jwt.Builder builder = Jwt.withTokenValue("t")
                .header("alg", "RS256")
                .subject(subject)
                .claim("scope", scope)
                .issuedAt(NOW)
                .expiresAt(NOW.plusSeconds(3600));
        if (version != null) {
            builder.claim(AccountTokenCheck.VERSION_CLAIM, version);
        }
        return builder.build();
    }

    @Test
    void aTokenOfTheCurrentVersionAndRoleIsAccepted() {
        account("jane@x.test", 2, "ROLE_CUSTOMER");

        assertFalse(check.validate(token("jane@x.test", "ROLE_CUSTOMER FACTOR_PASSWORD", 2))
                .hasErrors());
    }

    @Test
    void aTokenOfAnOlderVersionIsRejected() {
        account("jane@x.test", 3, "ROLE_CUSTOMER");

        assertTrue(check.validate(token("jane@x.test", "ROLE_CUSTOMER", 2)).hasErrors());
    }

    /** Tokens issued before V39 carry no version claim: they count as the column's default, 0. */
    @Test
    void aTokenWithoutTheClaimIsVersionZero() {
        account("jane@x.test", 0, "ROLE_CUSTOMER");
        assertFalse(check.validate(token("jane@x.test", "ROLE_CUSTOMER", null)).hasErrors());

        account("joe@x.test", 1, "ROLE_CUSTOMER");
        assertTrue(check.validate(token("joe@x.test", "ROLE_CUSTOMER", null)).hasErrors());
    }

    @Test
    void aDemotedAccountsAdminTokenIsRejected() {
        account("former@x.test", 0, "ROLE_CUSTOMER");

        assertTrue(check.validate(token("former@x.test", "ROLE_ADMIN FACTOR_PASSWORD", 0))
                .hasErrors());
    }

    @Test
    void aDeletedAccountsTokenIsRejected() {
        when(users.findTokenState("gone@x.test")).thenReturn(Optional.empty());

        assertTrue(check.validate(token("gone@x.test", "ROLE_CUSTOMER", 0)).hasErrors());
    }

    @Test
    void theAccountIsReadOncePerIntervalAndCaseInsensitively() {
        account("jane@x.test", 0, "ROLE_CUSTOMER");

        check.validate(token("jane@x.test", "ROLE_CUSTOMER", 0));
        check.validate(token("JANE@x.test", "ROLE_CUSTOMER", 0));
        verify(users, times(1)).findTokenState(any());

        clock.advance(AccountTokenCheck.CACHE_TTL.plus(Duration.ofMillis(1)));
        check.validate(token("jane@x.test", "ROLE_CUSTOMER", 0));
        verify(users, times(2)).findTokenState(any());
    }

    @Test
    void revokingAllTokensAppliesAtOnceOnThisReplicaAndTellsTheStreams() {
        account("jane@x.test", 0, "ROLE_CUSTOMER");
        Jwt before = token("jane@x.test", "ROLE_CUSTOMER", 0);
        assertFalse(check.validate(before).hasErrors());

        when(users.incrementTokenVersion("jane@x.test")).thenReturn(1);
        account("jane@x.test", 1, "ROLE_CUSTOMER");
        check.revokeAllTokens("jane@x.test");

        assertTrue(check.validate(before).hasErrors(), "no wait for the cache interval");
        assertFalse(check.validate(token("jane@x.test", "ROLE_CUSTOMER", 1)).hasErrors());
        verify(events).publishEvent(new AccountTokensRevokedEvent("jane@x.test"));
    }

    @Test
    void revokingAnUnknownAccountDoesNothing() {
        when(users.incrementTokenVersion("nobody@x.test")).thenReturn(0);

        check.revokeAllTokens("nobody@x.test");

        verify(events, never()).publishEvent(any());
    }

    @Test
    void aDatabaseFailureRejectsTokensWithoutFreshAccountState() {
        when(users.findTokenState("new@x.test")).thenThrow(new DataAccessResourceFailureException("down"));
        assertTrue(check.validate(token("new@x.test", "ROLE_CUSTOMER", 0)).hasErrors());

        Jwt admin = token("jane@x.test", "ROLE_ADMIN", 4);
        account("jane@x.test", 4, "ROLE_ADMIN");
        assertFalse(check.validate(admin).hasErrors());
        when(users.findTokenState("jane@x.test")).thenThrow(new DataAccessResourceFailureException("down"));
        clock.advance(AccountTokenCheck.CACHE_TTL.minusMillis(1));
        assertFalse(check.validate(admin).hasErrors(), "the account cache is still fresh");
        clock.advance(Duration.ofMillis(1));
        assertTrue(check.validate(admin).hasErrors(), "the outage does not extend the cache lifetime");

        org.mockito.Mockito.doReturn(Optional.empty()).when(users).findTokenState("jane@x.test");
        assertTrue(check.validate(admin).hasErrors(), "recovery reads the current state");
    }

    @Test
    void aTokenWithoutSubjectIsRejected() {
        Jwt anonymous = Jwt.withTokenValue("t")
                .header("alg", "RS256")
                .claim("scope", "ROLE_ADMIN")
                .build();

        assertTrue(check.validate(anonymous).hasErrors());
    }

    // ── ADR-025: the customer endpoints need a verified address ─────────────

    @Test
    void anAccountWithAVerifiedAddressMayUseTheCustomerEndpoints() {
        when(users.findTokenState("jane@example.com"))
                .thenReturn(Optional.of(state(0, "ROLE_CUSTOMER", java.time.Instant.parse("2026-12-01T00:00:00Z"))));

        assertTrue(check.emailVerified("jane@example.com"));
    }

    @Test
    void anUnverifiedCustomerMayNotButAnAdminMay() {
        account("jane@example.com", 0, "ROLE_CUSTOMER");
        account("admin", 0, "ROLE_ADMIN");

        assertFalse(check.emailVerified("jane@example.com"));
        assertTrue(check.emailVerified("admin"));
    }

    @Test
    void verificationFailsClosedForUnknownOrUnreadableAccounts() {
        when(users.findTokenState("ghost@example.com")).thenReturn(Optional.empty());
        when(users.findTokenState("down@example.com"))
                .thenThrow(new org.springframework.dao.DataAccessResourceFailureException("down"));

        assertFalse(check.emailVerified("ghost@example.com"));
        assertFalse(check.emailVerified("down@example.com"));
        assertFalse(check.emailVerified(null));
    }

    /** A cached "not verified" may be older than the code the customer has just entered. */
    @Test
    void notVerifiedIsReadAgainWhileVerifiedIsCached() {
        when(users.findTokenState("jane@example.com"))
                .thenReturn(Optional.of(state(0, "ROLE_CUSTOMER", null)))
                .thenReturn(Optional.of(state(0, "ROLE_CUSTOMER", java.time.Instant.parse("2026-12-01T00:00:00Z"))));
        check.validate(token("jane@example.com", "ROLE_CUSTOMER", 0)); // caches "not verified"

        assertTrue(check.emailVerified("jane@example.com"));
        assertTrue(check.emailVerified("jane@example.com"));

        verify(users, times(2)).findTokenState("jane@example.com");
    }

    /** The read finds the old version, the revocation overtakes it, and only then is the state cached. */
    @Test
    void aReadOvertakenByARevocationIsNotCached() {
        var before = Optional.of(state(0, "ROLE_CUSTOMER", null));
        when(users.incrementTokenVersion("jane@x.test")).thenReturn(1);
        when(users.findTokenState("jane@x.test"))
                .thenAnswer(invocation -> {
                    check.revokeAllTokens("jane@x.test");
                    return before;
                })
                .thenReturn(Optional.of(state(1, "ROLE_CUSTOMER", null)));

        check.validate(token("jane@x.test", "ROLE_CUSTOMER", 0));

        assertTrue(check.validate(token("jane@x.test", "ROLE_CUSTOMER", 0)).hasErrors());
    }
}
