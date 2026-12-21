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
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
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
    private final AccountTokenCheck accounts = mock(AccountTokenCheck.class);
    private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);
    private final MutableTestClock clock = new MutableTestClock(Instant.parse("2026-12-21T10:00:00Z"));
    private final List<EmailVerificationCodeIssuedEvent> sent = new ArrayList<>();
    private EmailVerificationService service;
    private AppUser jane;

    @BeforeEach
    void setUp() {
        service = new EmailVerificationService(users, accounts, publisher, clock);
        jane = new AppUser(EMAIL, "hash", "Jane", null, "ROLE_CUSTOMER");
        when(users.findByEmailForUpdate(EMAIL)).thenReturn(Optional.of(jane));
        doAnswer(inv -> sent.add(inv.getArgument(0))).when(publisher).publishEvent(any(Object.class));
    }

    private String lastCode() {
        return sent.get(sent.size() - 1).code();
    }

    @Test
    void registrationIssuesASixDigitCodeAndStoresOnlyItsHash() {
        service.issueFor(jane);

        assertEquals(1, sent.size());
        assertTrue(lastCode().matches("\\d{6}"), lastCode());
        assertEquals(EMAIL, sent.get(0).email());
        assertEquals(15, sent.get(0).validMinutes());
        assertEquals(EmailVerificationService.hash(lastCode()), jane.getVerificationCodeHash());
        assertNotEquals(lastCode(), jane.getVerificationCodeHash());
        assertFalse(sent.get(0).toString().contains(lastCode()), "the code must not reach a log");
    }

    @Test
    void theRightCodeVerifiesTheAddressAndAppliesAtOnce() {
        service.issueFor(jane);

        service.verify(EMAIL, " " + lastCode() + " ");

        assertTrue(jane.isEmailVerified());
        assertNull(jane.getVerificationCodeHash());
        verify(accounts).forget(EMAIL);
        // Submitting again is harmless.
        service.verify(EMAIL, "000000");
    }

    @Test
    void everyFailureGivesTheSameAnswer() {
        // No code was ever issued (an account from before verification existed).
        assertEquals(
                InvalidVerificationCodeException.MESSAGE,
                assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, "123456"))
                        .getMessage());

        service.issueFor(jane);
        String wrong = lastCode().equals("000000") ? "000001" : "000000";
        for (String code : List.of(wrong, "12345", "abcdef")) {
            assertEquals(
                    InvalidVerificationCodeException.MESSAGE,
                    assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, code))
                            .getMessage());
        }
        assertFalse(jane.isEmailVerified());
        verify(accounts, never()).forget(any());
    }

    @Test
    void fiveWrongGuessesUseTheCodeUp() {
        service.issueFor(jane);
        String right = lastCode();
        String wrong = right.equals("000000") ? "000001" : "000000";
        for (int i = 0; i < EmailVerificationService.MAX_ATTEMPTS; i++) {
            assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, wrong));
        }

        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, right));
        assertFalse(jane.isEmailVerified());
    }

    @Test
    void anExpiredCodeIsRefused() {
        service.issueFor(jane);
        clock.advance(EmailVerificationService.CODE_TTL);

        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, lastCode()));
    }

    @Test
    void aNewCodeAtMostOnceAMinuteWithFreshAttemptsAndTheOldCodeGone() {
        service.issueFor(jane);
        String first = lastCode();
        String wrong = first.equals("000000") ? "000001" : "000000";
        assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, wrong));

        assertThrows(VerificationCodeThrottledException.class, () -> service.resend(EMAIL));
        clock.advance(Duration.ofSeconds(60));
        service.resend(EMAIL);

        assertEquals(2, sent.size());
        assertEquals(0, jane.getVerificationAttempts());
        if (!first.equals(lastCode())) {
            assertThrows(InvalidVerificationCodeException.class, () -> service.verify(EMAIL, first));
        }
        service.verify(EMAIL, lastCode());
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
        service.verify("admin", "000000");

        assertTrue(sent.isEmpty());
    }
}
