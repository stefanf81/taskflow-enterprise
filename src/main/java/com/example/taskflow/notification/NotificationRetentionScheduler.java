package com.example.taskflow.notification;

import com.example.taskflow.core.SchedulerProperties;
import com.example.taskflow.notification.internal.NotificationOutboxRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Keeps the outbox table bounded: once a day, deletes delivered ({@code SENT}) rows and abandoned
 * rows ({@code FAILED} at {@link OutboxBackoff#MAX_ATTEMPTS}, which the relay never claims again)
 * that are older than {@code app.notification.retention-days} (default 30), and sensitive rows
 * (verification, recovery and booking codes) older than {@value #SENSITIVE_RETENTION_DAYS} day once
 * their {@code expires_at} (if any) has passed so active booking challenges can still be resent.
 * Both hold the customer's address and the message text, and neither will be sent again. Rows still
 * PENDING / PROCESSING, or FAILED with retries left, are never touched, however old, so undelivered
 * mail is not lost.
 *
 * <p>The age is measured from {@code sent_at}, the instant the row was enqueued.
 * Configure the schedule with {@code app.notification.retention-cron} (Spring cron, default 03:30
 * every day).
 */
@Component
class NotificationRetentionScheduler {

    static final int SENSITIVE_RETENTION_DAYS = 1;

    private static final Logger logger = LoggerFactory.getLogger(NotificationRetentionScheduler.class);

    private final NotificationOutboxRepository outboxRepository;
    private final Clock clock;
    private final int retentionDays;
    private final boolean schedulersEnabled;

    @Autowired
    public NotificationRetentionScheduler(
            NotificationOutboxRepository outboxRepository,
            Clock clock,
            NotificationProperties properties,
            SchedulerProperties schedulers) {
        this(outboxRepository, clock, properties.retentionDays(), schedulers.enabled());
    }

    NotificationRetentionScheduler(
            NotificationOutboxRepository outboxRepository, Clock clock, int retentionDays, boolean schedulersEnabled) {
        this.outboxRepository = outboxRepository;
        this.clock = clock;
        this.retentionDays = retentionDays;
        this.schedulersEnabled = schedulersEnabled;
    }

    @Scheduled(cron = "${app.notification.retention-cron:" + NotificationProperties.DEFAULT_RETENTION_CRON + "}")
    public void scheduledPurge() {
        if (schedulersEnabled) {
            purgeOldSent();
        }
    }

    /** @return number of rows deleted */
    @Transactional
    public int purgeOldSent() {
        LocalDateTime now = LocalDateTime.now(clock);
        Instant nowInstant = clock.instant();
        LocalDateTime cutoff = now.minusDays(retentionDays);
        LocalDateTime sensitiveCutoff = now.minusDays(Math.min(retentionDays, SENSITIVE_RETENTION_DAYS));
        int sensitiveSent = outboxRepository.deleteSensitiveSentBefore(sensitiveCutoff, nowInstant);
        int sensitiveAbandoned = outboxRepository.deleteSensitiveAbandonedBefore(
                OutboxBackoff.MAX_ATTEMPTS, sensitiveCutoff, nowInstant);
        int sent = outboxRepository.deleteSentBefore(cutoff);
        int abandoned = outboxRepository.deleteAbandonedBefore(OutboxBackoff.MAX_ATTEMPTS, cutoff);
        if (sensitiveSent + sensitiveAbandoned > 0) {
            logger.info(
                    "Outbox retention removed {} SENT and {} abandoned FAILED sensitive notification(s) older than {} day(s)",
                    sensitiveSent,
                    sensitiveAbandoned,
                    Math.min(retentionDays, SENSITIVE_RETENTION_DAYS));
        }
        if (sent + abandoned > 0) {
            logger.info(
                    "Outbox retention removed {} SENT and {} abandoned FAILED notification(s) older than {} days",
                    sent,
                    abandoned,
                    retentionDays);
        }
        return sensitiveSent + sensitiveAbandoned + sent + abandoned;
    }
}
