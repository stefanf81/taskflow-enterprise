package com.example.taskflow.auth;

import com.example.taskflow.auth.internal.UserRepository;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Proves that a customer owns the address of their account (issue #215, ADR-025). Registration
 * issues a 6-digit code, e-mailed through the notification outbox; entering it marks the address
 * verified, and only then do the customer appointment endpoints answer (see
 * {@link AccountTokenCheck#emailVerified}).
 *
 * <ul>
 *   <li>The code is random ({@link SecureRandom}); only its SHA-256 is stored.
 *   <li>It is valid for {@link #CODE_TTL}; {@link #MAX_ATTEMPTS} wrong guesses use it up.
 *   <li>A new code (which gets fresh attempts) can be requested once per {@link #RESEND_INTERVAL}, so
 *       an attacker gets at most 5 guesses a minute against 10^6 codes (the auth rate limit applies
 *       on top).
 *   <li>Every failure gives the same answer ({@link InvalidVerificationCodeException}).
 * </ul>
 */
@Service
class EmailVerificationService {

    static final Duration CODE_TTL = Duration.ofMinutes(15);
    static final int MAX_ATTEMPTS = 5;
    static final Duration RESEND_INTERVAL = Duration.ofSeconds(60);

    private final UserRepository users;
    private final AccountTokenCheck accounts;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();

    EmailVerificationService(
            UserRepository users, AccountTokenCheck accounts, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.accounts = accounts;
        this.events = events;
        this.clock = clock;
    }

    /** Issues a code for a just-registered account (no throttle: it is the first one). */
    @Transactional
    void issueFor(AppUser user) {
        issue(user, Instant.now(clock));
    }

    /**
     * E-mails a new code to the signed-in account. Nothing happens for an account that is already
     * verified (or an admin, verified by role).
     *
     * @throws VerificationCodeThrottledException within {@link #RESEND_INTERVAL} of the last code
     */
    @Transactional
    void resend(String email) {
        AppUser user = users.findByEmailForUpdate(email).orElseThrow(InvalidVerificationCodeException::new);
        if (verified(user)) {
            return;
        }
        Instant now = Instant.now(clock);
        Instant lastSent = user.getVerificationCodeSentAt();
        if (lastSent != null && now.isBefore(lastSent.plus(RESEND_INTERVAL))) {
            throw new VerificationCodeThrottledException();
        }
        issue(user, now);
    }

    /**
     * Marks the signed-in account's address verified if {@code code} is its current, unexpired code.
     * Succeeds again for an account that is already verified, so a repeated submit is harmless.
     *
     * @throws InvalidVerificationCodeException for a wrong, expired, used-up or missing code
     */
    @Transactional(noRollbackFor = InvalidVerificationCodeException.class)
    void verify(String email, String code) {
        // The row lock serialises guesses, so parallel requests cannot exceed MAX_ATTEMPTS.
        AppUser user = users.findByEmailForUpdate(email).orElseThrow(InvalidVerificationCodeException::new);
        if (verified(user)) {
            return;
        }
        Instant now = Instant.now(clock);
        String expected = user.getVerificationCodeHash();
        if (expected == null
                || user.getVerificationCodeExpiresAt() == null
                || !now.isBefore(user.getVerificationCodeExpiresAt())
                || user.getVerificationAttempts() >= MAX_ATTEMPTS) {
            throw new InvalidVerificationCodeException();
        }
        if (code == null
                || !code.trim().matches("\\d{6}")
                || !MessageDigest.isEqual(
                        expected.getBytes(StandardCharsets.US_ASCII),
                        hash(code.trim()).getBytes(StandardCharsets.US_ASCII))) {
            // Counted even for a malformed code, and committed despite the exception (noRollbackFor).
            user.recordWrongVerificationCode();
            throw new InvalidVerificationCodeException();
        }
        user.markEmailVerified(now);
        // The customer endpoints read the cached account state: apply the change at once here.
        accounts.forget(email);
    }

    private void issue(AppUser user, Instant now) {
        String code = "%06d".formatted(random.nextInt(1_000_000));
        user.issueVerificationCode(hash(code), now.plus(CODE_TTL), now);
        users.save(user);
        events.publishEvent(new EmailVerificationCodeIssuedEvent(user.getEmail(), code, CODE_TTL.toMinutes()));
    }

    private static boolean verified(AppUser user) {
        return user.isEmailVerified() || "ROLE_ADMIN".equals(user.getRole());
    }

    static String hash(String code) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(code.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
