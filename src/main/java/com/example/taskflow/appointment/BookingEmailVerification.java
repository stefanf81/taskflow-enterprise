package com.example.taskflow.appointment;

import com.example.taskflow.core.SchedulerProperties;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** A guest proves control of an address without creating an account or reserving a slot. */
@Component
class BookingEmailVerification {
    private static final Duration CODE_TTL = Duration.ofHours(24);
    private static final Duration RESEND_INTERVAL = Duration.ofMinutes(5);
    private static final int MAX_SENDS = 3;

    private record Challenge(String codeHash, long expiresAtMillis, int sendCount, long nextResendAtMillis) {}

    private final JdbcTemplate jdbc;
    private final BookingEmailLock databaseLock;
    private final ApplicationEventPublisher events;
    private final BookingEmailResender resender;
    private final Clock clock;
    private final SchedulerProperties schedulers;
    private final TransactionTemplate transactions;
    private final EmailLockStripes stripes = new EmailLockStripes(64, EmailLockStripes.DEFAULT_MAX_WAIT);
    private final SecureRandom random = new SecureRandom();

    BookingEmailVerification(
            JdbcTemplate jdbc,
            BookingEmailLock databaseLock,
            ApplicationEventPublisher events,
            BookingEmailResender resender,
            Clock clock,
            SchedulerProperties schedulers,
            PlatformTransactionManager transactionManager) {
        this.jdbc = jdbc;
        this.databaseLock = databaseLock;
        this.events = events;
        this.resender = resender;
        this.clock = clock;
        this.schedulers = schedulers;
        transactions = new TransactionTemplate(transactionManager);
    }

    /** One active code per address. Only a request without a code may requeue the original mail. */
    boolean confirmOrSend(String email, @Nullable String code) {
        var stripe = stripes.acquire(email);
        try {
            return Boolean.TRUE.equals(transactions.execute(status -> {
                databaseLock.lockForCurrentTransaction(email);
                Instant now = clock.instant();
                String emailHash = HexFormat.of().formatHex(hash(BookingEmailLock.key(email)));
                Challenge current = jdbc.query(
                        """
                        SELECT code_hash, expires_at_ms, send_count,
                               COALESCE(next_resend_at_ms, expires_at_ms - ?)
                        FROM booking_email_challenges
                        WHERE email_hash = ? AND expires_at_ms > ?
                        """,
                        rs -> rs.next()
                                ? new Challenge(rs.getString(1), rs.getLong(2), rs.getInt(3), rs.getLong(4))
                                : null,
                        CODE_TTL.minus(RESEND_INTERVAL).toMillis(),
                        emailHash,
                        now.toEpochMilli());
                if (current != null) {
                    if (code != null) {
                        return code.matches("[A-Za-z0-9_-]{16}")
                                && MessageDigest.isEqual(HexFormat.of().parseHex(current.codeHash()), hash(code));
                    }
                    if (current.sendCount() < MAX_SENDS
                            && current.nextResendAtMillis() <= now.toEpochMilli()
                            && resender.requeue(
                                    BookingEmailLock.key(email), Instant.ofEpochMilli(current.expiresAtMillis()))) {
                        jdbc.update("""
                                UPDATE booking_email_challenges
                                SET send_count = send_count + 1, next_resend_at_ms = ?
                                WHERE email_hash = ?
                                """, now.plus(RESEND_INTERVAL).toEpochMilli(), emailHash);
                    }
                    return false;
                }

                byte[] secret = new byte[12];
                random.nextBytes(secret);
                String issued = Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
                Instant expiresAt = now.plus(CODE_TTL);
                jdbc.update("DELETE FROM booking_email_challenges WHERE email_hash = ?", emailHash);
                jdbc.update(
                        "INSERT INTO booking_email_challenges (email_hash, code_hash, expires_at_ms) VALUES (?, ?, ?)",
                        emailHash,
                        HexFormat.of().formatHex(hash(issued)),
                        expiresAt.toEpochMilli());
                events.publishEvent(new BookingEmailCodeIssuedEvent(email.trim(), issued, expiresAt));
                return false;
            }));
        } finally {
            stripe.unlock();
        }
    }

    @Scheduled(fixedDelay = 3_600_000, initialDelay = 600_000)
    void purgeExpired() {
        if (schedulers.enabled()) {
            jdbc.update("DELETE FROM booking_email_challenges WHERE expires_at_ms <= ?", clock.millis());
        }
    }

    private static byte[] hash(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
