package com.example.taskflow.auth;

import com.example.taskflow.auth.internal.UserRepository;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import org.jspecify.annotations.Nullable;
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
 *   <li>A new code (which gets fresh attempts) can be requested once per {@link #RESEND_INTERVAL} and
 *       {@link #MAX_CODES_PER_WINDOW} times per {@link #CODE_WINDOW}, registrations included. That
 *       leaves an attacker 25 guesses a day against 10^6 codes, and is also all the mail anyone can
 *       cause to an address that is not theirs.
 *   <li>Every failure gives the same answer ({@link InvalidVerificationCodeException}).
 *   <li>The first email of the window also contains a 96-bit recovery code. A resend cannot
 *       replace it and failed guesses against the short code cannot consume it.
 * </ul>
 */
@Service
class EmailVerificationService {

    static final Duration CODE_TTL = Duration.ofMinutes(15);
    static final int MAX_ATTEMPTS = 5;
    static final Duration RESEND_INTERVAL = Duration.ofSeconds(60);
    static final Duration CODE_WINDOW = Duration.ofHours(24);
    static final int MAX_CODES_PER_WINDOW = 5;

    private final UserRepository users;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();

    EmailVerificationService(UserRepository users, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Creates the account together with its first code (no throttle), in one transaction. Stored
     * first and given its code afterwards, a second registration of the same address could take the
     * account over in between, and saving the code then put the first registration's password back.
     * If the code cannot be queued there is no account either, and the caller sees the failure.
     */
    @Transactional
    void register(AppUser user) {
        issue(users.saveAndFlush(user), Instant.now(clock));
    }

    /**
     * E-mails a new code to the signed-in account. Nothing happens for an account that is already
     * verified (or an admin, verified by role).
     *
     * @throws VerificationCodeThrottledException within {@link #RESEND_INTERVAL} of the last code, or
     *     when the address has had {@link #MAX_CODES_PER_WINDOW} codes in {@link #CODE_WINDOW}
     */
    @Transactional
    void resend(String email) {
        AppUser user = users.findByEmailForUpdate(email).orElseThrow(InvalidVerificationCodeException::new);
        if (verified(user)) {
            return;
        }
        Instant now = Instant.now(clock);
        if (dailyLimitReached(user, now)) {
            throw new VerificationCodeThrottledException(VerificationCodeThrottledException.DAILY_LIMIT);
        }
        if (sentRecently(user, now)) {
            throw new VerificationCodeThrottledException(VerificationCodeThrottledException.TOO_SOON);
        }
        issue(user, now);
    }

    /**
     * Registration of an address whose account was never verified: nobody has proven that address, so
     * the account passes to whoever registers it now (new password and details; every session of the
     * earlier registration ends). Otherwise someone who registers an address they do not own would
     * keep its real owner out for good. Entering the e-mailed code settles who owns it.
     *
     * <p>A new code is e-mailed within the same limits as {@link #resend}; beyond them the account
     * still changes hands and the last code sent to the address stays the valid one.
     *
     * @return false when the address has a verified account or an admin one, which is left untouched
     */
    @Transactional
    boolean reregisterUnverified(String email, String passwordHash, String fullName, @Nullable String phone) {
        AppUser user = users.findByEmailForUpdate(email).orElse(null);
        if (user == null || verified(user)) {
            return false;
        }
        user.reregister(passwordHash, fullName, phone);
        events.publishEvent(new AccountTokensRevokedEvent(user.getEmail()));
        Instant now = Instant.now(clock);
        if (!dailyLimitReached(user, now) && !sentRecently(user, now)) {
            issue(user, now);
        }
        return true;
    }

    private static boolean sentRecently(AppUser user, Instant now) {
        Instant lastSent = user.getVerificationCodeSentAt();
        return lastSent != null && now.isBefore(lastSent.plus(RESEND_INTERVAL));
    }

    private static boolean dailyLimitReached(AppUser user, Instant now) {
        return user.verificationCodesSentWithin(CODE_WINDOW, now) >= MAX_CODES_PER_WINDOW;
    }

    /**
     * Marks the signed-in account's address verified if {@code code} is its current, unexpired code.
     * Succeeds again for an account that is already verified, so a repeated submit is harmless.
     *
     * @param tokenVersion the account version the caller's token was issued for. A token from before a
     *     {@link #reregisterUnverified} (still accepted for a moment by another replica) must not
     *     verify the account for whoever registered it since.
     * @throws InvalidVerificationCodeException for a wrong, expired, used-up or missing code
     */
    @Transactional(noRollbackFor = InvalidVerificationCodeException.class)
    void verify(String email, int tokenVersion, String code) {
        // The row lock serialises guesses, so parallel requests cannot exceed MAX_ATTEMPTS.
        AppUser user = users.findByEmailForUpdate(email).orElseThrow(InvalidVerificationCodeException::new);
        if (verified(user)) {
            return;
        }
        Instant now = Instant.now(clock);
        if (tokenVersion != user.getTokenVersion()) {
            throw new InvalidVerificationCodeException();
        }
        String entered = code == null ? "" : code.trim();
        if (entered.matches("[A-Za-z0-9_-]{16}")) {
            if (user.verificationCodesSentWithin(CODE_WINDOW, now) == 0
                    || !matches(user.getVerificationRecoveryHash(), entered)) {
                throw new InvalidVerificationCodeException();
            }
            user.markEmailVerified(now);
            return;
        }
        String expected = user.getVerificationCodeHash();
        if (expected == null
                || user.getVerificationCodeExpiresAt() == null
                || !now.isBefore(user.getVerificationCodeExpiresAt())
                || user.getVerificationAttempts() >= MAX_ATTEMPTS) {
            throw new InvalidVerificationCodeException();
        }
        if (!entered.matches("\\d{6}") || !matches(expected, entered)) {
            // Counted even for a malformed code, and committed despite the exception (noRollbackFor).
            user.recordWrongVerificationCode();
            throw new InvalidVerificationCodeException();
        }
        user.markEmailVerified(now);
    }

    private void issue(AppUser user, Instant now) {
        String code = "%06d".formatted(random.nextInt(1_000_000));
        String recoveryCode = null;
        if (user.verificationCodesSentWithin(CODE_WINDOW, now) == 0 || user.getVerificationRecoveryHash() == null) {
            byte[] secret = new byte[12];
            random.nextBytes(secret);
            recoveryCode = Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
            user.setVerificationRecoveryHash(hash(recoveryCode));
        }
        user.issueVerificationCode(hash(code), now.plus(CODE_TTL), now, CODE_WINDOW);
        users.save(user);
        events.publishEvent(
                new EmailVerificationCodeIssuedEvent(user.getEmail(), code, CODE_TTL.toMinutes(), recoveryCode));
    }

    private static boolean matches(@Nullable String expected, String entered) {
        return expected != null
                && MessageDigest.isEqual(
                        expected.getBytes(StandardCharsets.US_ASCII),
                        hash(entered).getBytes(StandardCharsets.US_ASCII));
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
