package com.example.taskflow.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.example.taskflow.auth.internal.UserRepository;
import com.example.taskflow.testsupport.MutableTestClock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/** Issue #215 / ADR-025: proving the address of a customer account with an e-mailed code. */
class EmailVerificationServiceTest {

    private static final String EMAIL = "jane@example.com";

    private final UserRepository users = mock(UserRepository.class);
    private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);
    private final MutableTestClock clock = new MutableTestClock(Instant.parse("2026-12-21T10:00:00Z"));
    private final List<EmailVerificationCodeIssuedEvent> sent = new ArrayList<>();
    private final List<Object> others = new ArrayList<>();
    private EmailVerificationService service;
    private AppUser jane;

    @BeforeEach
    void setUp() {
        service = new EmailVerificationService(users, publisher, clock);
        jane = new AppUser(EMAIL, "hash", "Jane", null, "ROLE_CUSTOMER");
        when(users.findByEmailForUpdate(EMAIL)).thenReturn(Optional.of(jane));
        when(users.saveAndFlush(jane)).thenReturn(jane);
        doAnswer(inv -> {
                    if (inv.getArgument(0) instanceof EmailVerificationCodeIssuedEvent issued) sent.add(issued);
                    else others.add(inv.getArgument(0));
                    return null;
                })
                .when(publisher)
                .publishEvent(any(Object.class));
    }

    private String lastCode() {
        return sent.get(sent.size() - 1).code();
    }

    @Test
    void registrationIssuesASixDigitCodeAndStoresOnlyItsHash() {
        service.register(jane);

        assertEquals(1, sent.size());
        assertTrue(lastCode().matches("\\d{6}"), lastCode());
        assertEquals(EMAIL, sent.get(0).email());
        assertEquals(15, sent.get(0).validMinutes());
        assertEquals(EmailVerificationService.hash(lastCode()), jane.getVerificationCodeHash());
        assertNotEquals(lastCode(), jane.getVerificationCodeHash());
        assertFalse(sent.get(0).toString().contains(lastCode()), "the code must not reach a log");
    }

    @Test
    void theRightCodeVerifiesTheAddress() {
        service.register(jane);

        service.verify(EMAIL, 0, " " + lastCode() + " ");

        assertTrue(jane.isEmailVerified());
        assertNull(jane.getVerificationCodeHash());
        // Submitting again is harmless.
        service.verify(EMAIL, 0, "000000");
    }

    @Test
    void everyFailureGivesTheSameAnswer() {
        // No code was ever issued (an account from before verification existed).
        assertEquals(
                InvalidVerificationCodeException.MESSAGE,
                assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, "123456"))
                        .getMessage());

        service.register(jane);
        String wrong = lastCode().equals("000000") ? "000001" : "000000";
        for (String code : List.of(wrong, "12345", "abcdef")) {
            assertEquals(
                    InvalidVerificationCodeException.MESSAGE,
                    assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, code))
                            .getMessage());
        }
        assertFalse(jane.isEmailVerified());
    }

    @Test
    void fiveWrongGuessesUseTheCodeUp() {
        service.register(jane);
        String right = lastCode();
        String wrong = right.equals("000000") ? "000001" : "000000";
        for (int i = 0; i < EmailVerificationService.MAX_ATTEMPTS; i++) {
            assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, wrong));
        }

        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, right));
        assertFalse(jane.isEmailVerified());
    }

    @Test
    void mailboxOwnerCanRecoverAfterShortCodeAndResendLimitsAreExhausted() {
        service.register(jane);
        String recovery = sent.getFirst().recoveryCode();
        assertTrue(recovery.matches("[A-Za-z0-9_-]{16}"));
        assertFalse(sent.getFirst().toString().contains(recovery));
        for (int i = 1; i < EmailVerificationService.MAX_CODES_PER_WINDOW; i++) {
            clock.advance(EmailVerificationService.RESEND_INTERVAL);
            service.resend(EMAIL);
            assertNull(sent.getLast().recoveryCode());
        }
        String wrong = lastCode().equals("000000") ? "000001" : "000000";
        for (int i = 0; i < EmailVerificationService.MAX_ATTEMPTS; i++) {
            assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, wrong));
        }
        clock.advance(EmailVerificationService.CODE_TTL);
        assertThrows(VerificationCodeThrottledException.class, () -> service.resend(EMAIL));
        assertTrue(service.reregisterUnverified(EMAIL, "real-owner", "Jane", null));
        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, recovery));
        service.verify(EMAIL, 1, recovery);
        assertTrue(jane.isEmailVerified());
        assertNull(jane.getVerificationRecoveryHash());
    }

    @Test
    void recoveryCodeExpiresWithItsSendWindow() {
        service.register(jane);
        String recovery = sent.getFirst().recoveryCode();
        clock.advance(EmailVerificationService.CODE_WINDOW);

        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, recovery));
    }

    @Test
    void anExpiredCodeIsRefused() {
        service.register(jane);
        clock.advance(EmailVerificationService.CODE_TTL);

        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, lastCode()));
    }

    @Test
    void aNewCodeAtMostOnceAMinuteWithFreshAttemptsAndTheOldCodeGone() {
        service.register(jane);
        String first = lastCode();
        String wrong = first.equals("000000") ? "000001" : "000000";
        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, wrong));

        assertThrows(VerificationCodeThrottledException.class, () -> service.resend(EMAIL));
        clock.advance(Duration.ofSeconds(60));
        service.resend(EMAIL);

        assertEquals(2, sent.size());
        assertEquals(0, jane.getVerificationAttempts());
        if (!first.equals(lastCode())) {
            assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, first));
        }
        service.verify(EMAIL, 0, lastCode());
        assertTrue(jane.isEmailVerified());
    }

    @Test
    void anAccountFromBeforeVerificationCanRequestItsFirstCode() {
        service.resend(EMAIL);

        assertEquals(1, sent.size());
    }

    @Test
    void verifiedAccountsAndAdminsAreNeverSentACode() {
        jane.markEmailVerified(Instant.parse("2026-12-01T00:00:00Z"));
        AppUser admin = new AppUser("admin", "hash", "Owner", null, "ROLE_ADMIN");
        when(users.findByEmailForUpdate("admin")).thenReturn(Optional.of(admin));

        service.resend(EMAIL);
        service.resend("admin");
        service.verify("admin", 0, "000000");

        assertTrue(sent.isEmpty());
    }

    /** Bounds guessing (25 a day against 10^6 codes) and the mail anyone can cause to an address. */
    @Test
    void atMostFiveCodesADayRegistrationIncluded() {
        service.register(jane);
        for (int i = 0; i < 4; i++) {
            clock.advance(Duration.ofSeconds(60));
            service.resend(EMAIL);
        }
        assertEquals(5, sent.size());

        clock.advance(Duration.ofHours(1));
        VerificationCodeThrottledException refused =
                assertThrows(VerificationCodeThrottledException.class, () -> service.resend(EMAIL));
        assertEquals(VerificationCodeThrottledException.DAILY_LIMIT, refused.getMessage());
        // Registering the address again does not reset the count.
        assertTrue(service.reregisterUnverified(EMAIL, "other", "Other", null));
        assertEquals(5, sent.size());

        clock.advance(Duration.ofHours(23));
        service.resend(EMAIL);
        assertEquals(6, sent.size());
    }

    // ── An address nobody has proven passes to whoever registers it now ──────

    @Test
    void registeringAnUnverifiedAddressAgainReplacesTheAccountAndEndsItsSessions() {
        service.register(jane);
        String squattersCode = lastCode();
        clock.advance(Duration.ofMinutes(5));

        assertTrue(service.reregisterUnverified(EMAIL, "new-hash", "Real Jane", "555"));

        assertEquals("new-hash", jane.getPasswordHash());
        assertEquals(1, jane.getTokenVersion());
        assertEquals(List.of(new AccountTokensRevokedEvent(EMAIL)), others);
        assertEquals(2, sent.size());
        String code = lastCode();
        // A token of the earlier registration cannot verify the account for its new owner.
        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 0, code));
        if (!squattersCode.equals(code)) {
            assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, 1, squattersCode));
        }
        service.verify(EMAIL, 1, code);
        assertTrue(jane.isEmailVerified());
    }

    @Test
    void registeringAgainRightAfterACodeKeepsThatCodeValid() {
        service.register(jane);
        clock.advance(Duration.ofSeconds(10));

        assertTrue(service.reregisterUnverified(EMAIL, "new-hash", "Real Jane", null));

        assertEquals(1, sent.size());
        service.verify(EMAIL, 1, lastCode());
        assertTrue(jane.isEmailVerified());
    }

    @Test
    void verifiedAndAdminAccountsAreNeverHandedOver() {
        jane.markEmailVerified(Instant.parse("2026-12-01T00:00:00Z"));
        AppUser admin = new AppUser("admin", "hash", "Owner", null, "ROLE_ADMIN");
        when(users.findByEmailForUpdate("admin")).thenReturn(Optional.of(admin));

        assertFalse(service.reregisterUnverified(EMAIL, "evil", "Evil", null));
        assertFalse(service.reregisterUnverified("admin", "evil", "Evil", null));
        assertFalse(service.reregisterUnverified("nobody@example.com", "evil", "Evil", null));

        assertEquals("hash", jane.getPasswordHash());
        assertEquals("hash", admin.getPasswordHash());
        assertTrue(others.isEmpty());
        assertTrue(sent.isEmpty());
    }
}
