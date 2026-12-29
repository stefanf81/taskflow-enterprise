package com.example.taskflow.notification.internal;

import com.example.taskflow.notification.NotificationOutbox;
import jakarta.persistence.LockModeType;
import jakarta.persistence.QueryHint;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
public interface NotificationOutboxRepository extends JpaRepository<NotificationOutbox, Long> {
    List<NotificationOutbox> findTop100ByOrderBySentAtDescIdDesc();

    /** Leave queued and claimed messages alone: they will already be sent by the relay. */
    @Modifying
    @Query("""
            UPDATE NotificationOutbox n SET n.status = 'PENDING', n.retryCount = 0, n.nextAttemptAt = NULL
            WHERE lower(n.recipient) = :email AND n.sensitive = true
              AND n.expiresAt BETWEEN :expiryStart AND :expiryEnd
              AND n.message LIKE 'Subject: Your booking code - %'
              AND n.status IN ('SENT', 'FAILED')
            """)
    int requeueBookingVerification(
            @Param("email") String email,
            @Param("expiryStart") Instant expiryStart,
            @Param("expiryEnd") Instant expiryEnd);

    /** Whether this exact message was already enqueued for the recipient since {@code since}. */
    boolean existsByRecipientAndMessageAndSentAtAfter(String recipient, String message, LocalDateTime since);

    /** Mails enqueued for the recipient (any letter case) since {@code since} whose text matches a LIKE pattern. */
    @Query("SELECT COUNT(n) FROM NotificationOutbox n WHERE n.sentAt > :since "
            + "AND lower(n.recipient) = lower(:recipient) AND n.message LIKE :pattern")
    long countMailsLike(
            @Param("recipient") String recipient,
            @Param("pattern") String pattern,
            @Param("since") LocalDateTime since);

    /**
     * Atomically claim claimable rows for delivery. Uses PESSIMISTIC_WRITE with
     * a SKIP LOCKED hint (jakarta.persistence.lock.timeout = -2 → PostgreSQL
     * {@code FOR UPDATE SKIP LOCKED}) so multiple relay instances never load the
     * same row. On H2 the hint degrades to a regular {@code FOR UPDATE}, which is
     * fine for the single-instance dev/test path.
     *
     * <p>Rows in backoff ({@code nextAttemptAt} in the future) are not claimable; a
     * {@code null} {@code nextAttemptAt} means "immediately".
     *
     * <p>The caller must, within the same transaction, immediately flip each
     * claimed row to {@code PROCESSING} + record {@code claimedAt}/{@code claimedBy}
     * and commit before dispatching, so the lock is released and the row is
     * visible as claimed to other instances.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints({@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2")})
    @Query("SELECT n FROM NotificationOutbox n "
            + "WHERE (n.status = 'PENDING' OR (n.status = 'FAILED' AND n.retryCount < :max)) "
            + "AND (n.nextAttemptAt IS NULL OR n.nextAttemptAt <= :now) "
            + "ORDER BY n.id")
    List<NotificationOutbox> findClaimableForUpdate(
            @Param("max") int maxRetry, @Param("now") Instant now, Pageable pageable);

    /**
     * Stale-claim reclaim: rows claimed as PROCESSING whose {@code claimedAt} is
     * older than the threshold are presumed abandoned (the owning instance
     * crashed or hung mid-send). Locked {@code FOR UPDATE SKIP LOCKED} like the
     * claim query so two instances never reclaim (and count) the same row twice,
     * and a sender finishing at the same moment either wins the row lock first
     * (the row is then no longer PROCESSING) or finds its claim gone.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints({@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2")})
    @Query("SELECT n FROM NotificationOutbox n " + "WHERE n.status = 'PROCESSING' AND n.claimedAt < :threshold "
            + "ORDER BY n.id")
    List<NotificationOutbox> findStaleProcessing(@Param("threshold") Instant threshold, Pageable pageable);

    /**
     * Records a successful delivery, but only while the row is still PROCESSING and owned by the
     * claim identified by ({@code claimedBy}, {@code claimedAt}). Returns the number of rows
     * touched: 0 means the claim was lost (reclaimed, re-claimed by another worker, or deleted) and
     * the caller must not overwrite whatever happened since.
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE NotificationOutbox n SET n.status = 'SENT', n.claimedAt = NULL, n.claimedBy = NULL, "
            + "n.nextAttemptAt = NULL "
            + "WHERE n.id = :id AND n.status = 'PROCESSING' AND n.claimedBy = :claimedBy AND n.claimedAt = :claimedAt")
    int markSentIfClaimed(
            @Param("id") Long id, @Param("claimedBy") String claimedBy, @Param("claimedAt") Instant claimedAt);

    /**
     * Records a failed delivery (status FAILED, retry counter and backoff written by the caller),
     * with the same claim-ownership condition as {@link #markSentIfClaimed}.
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE NotificationOutbox n SET n.status = 'FAILED', n.retryCount = :retryCount, "
            + "n.nextAttemptAt = :nextAttemptAt, n.claimedAt = NULL, n.claimedBy = NULL "
            + "WHERE n.id = :id AND n.status = 'PROCESSING' AND n.claimedBy = :claimedBy AND n.claimedAt = :claimedAt")
    int markFailedIfClaimed(
            @Param("id") Long id,
            @Param("claimedBy") String claimedBy,
            @Param("claimedAt") Instant claimedAt,
            @Param("retryCount") int retryCount,
            @Param("nextAttemptAt") Instant nextAttemptAt);

    /**
     * Deletes the mails about a booking that still wait to be sent (first attempt or a retry), because
     * a newer one is being enqueued. Without this a retried "approved" could arrive after "cancelled".
     * A row being sent right now (PROCESSING) is left alone, and so are abandoned ones.
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = false)
    @Query("DELETE FROM NotificationOutbox n WHERE n.appointmentId = :appointmentId "
            + "AND (n.status = 'PENDING' OR (n.status = 'FAILED' AND n.retryCount < :max))")
    int deleteUnsentFor(@Param("appointmentId") Long appointmentId, @Param("max") int maxAttempts);

    /**
     * Gives up unsent rows whose {@code expiresAt} has passed: FAILED at the retry cap, which is never
     * claimed again and is purged by the retention job. Returns the number of rows.
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE NotificationOutbox n SET n.status = 'FAILED', n.retryCount = :max, n.nextAttemptAt = NULL "
            + "WHERE n.expiresAt <= :now "
            + "AND (n.status = 'PENDING' OR (n.status = 'FAILED' AND n.retryCount < :max))")
    int giveUpExpired(@Param("max") int maxAttempts, @Param("now") Instant now);

    /** Return an unstarted claim without charging a delivery attempt; never touch a newer claim. */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE NotificationOutbox n SET n.status = 'PENDING', n.claimedAt = NULL, n.claimedBy = NULL "
            + "WHERE n.id = :id AND n.status = 'PROCESSING' AND n.claimedBy = :claimedBy AND n.claimedAt = :claimedAt")
    int releaseIfClaimed(
            @Param("id") Long id, @Param("claimedBy") String claimedBy, @Param("claimedAt") Instant claimedAt);

    /** Retention: deletes delivered rows enqueued before the cutoff. Returns the number deleted. */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM NotificationOutbox n WHERE n.sensitive = false AND n.status = 'SENT' AND n.sentAt < :cutoff")
    int deleteSentBefore(@Param("cutoff") LocalDateTime cutoff);

    /**
     * Retention: deletes delivered sensitive rows (verification, recovery, booking codes) once past
     * the shorter cutoff and no longer eligible for resend ({@code expiresAt} null or elapsed).
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM NotificationOutbox n WHERE n.sensitive = true AND n.status = 'SENT' "
            + "AND n.sentAt < :cutoff AND (n.expiresAt IS NULL OR n.expiresAt <= :now)")
    int deleteSensitiveSentBefore(@Param("cutoff") LocalDateTime cutoff, @Param("now") Instant now);

    /**
     * Retention: deletes abandoned rows (FAILED at the retry cap, never claimed again) enqueued
     * before the cutoff. They hold a recipient address and a message body like delivered rows, and
     * nothing will ever send them. Returns the number deleted.
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM NotificationOutbox n WHERE n.sensitive = false AND n.status = 'FAILED' "
            + "AND n.retryCount >= :max AND n.sentAt < :cutoff")
    int deleteAbandonedBefore(@Param("max") int maxAttempts, @Param("cutoff") LocalDateTime cutoff);

    /**
     * Retention: deletes abandoned sensitive rows (FAILED at the retry cap) once past the shorter
     * cutoff and no longer eligible for resend ({@code expiresAt} null or elapsed).
     */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM NotificationOutbox n WHERE n.sensitive = true AND n.status = 'FAILED' "
            + "AND n.retryCount >= :max AND n.sentAt < :cutoff AND (n.expiresAt IS NULL OR n.expiresAt <= :now)")
    int deleteSensitiveAbandonedBefore(
            @Param("max") int maxAttempts, @Param("cutoff") LocalDateTime cutoff, @Param("now") Instant now);
}
