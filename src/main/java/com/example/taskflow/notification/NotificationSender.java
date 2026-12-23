package com.example.taskflow.notification;

import com.example.taskflow.notification.internal.NotificationOutboxRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Validates and snapshots a claim in a short transaction, sends without a transaction, then
 * conditionally records the outcome in another short transaction. A late outcome cannot overwrite
 * a newer claim. SMTP acceptance followed by a crash/DB failure can cause a duplicate: at-least-once.
 */
@Component
class NotificationSender {

    private static final Logger logger = LoggerFactory.getLogger(NotificationSender.class);

    public record Claim(Long id, String claimedBy, Instant claimedAt) {}

    private record Delivery(Claim claim, int retryCount, NotificationGateway.Message message) {}

    private final NotificationOutboxRepository outboxRepository;
    private final NotificationGateway gateway;
    private final Clock clock;
    private final Counter abandoned;
    private final TransactionTemplate readTransaction;
    private final TransactionTemplate outcomeTransaction;

    NotificationSender(
            NotificationOutboxRepository outboxRepository,
            NotificationGateway gateway,
            Clock clock,
            PlatformTransactionManager transactions,
            MeterRegistry meters) {
        this.outboxRepository = outboxRepository;
        this.gateway = gateway;
        this.clock = clock;
        this.abandoned = Counter.builder("taskflow.notification.abandoned")
                .description("Outbox messages given up after the last delivery attempt")
                .register(meters);
        readTransaction = new TransactionTemplate(transactions);
        readTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        readTransaction.setReadOnly(true);
        outcomeTransaction = new TransactionTemplate(transactions);
        outcomeTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Sends several claimed rows in one gateway call (one SMTP session), then records each outcome
     * in its own transaction. A claim that was lost meanwhile is skipped. NOT_SUPPORTED suspends an
     * accidental caller transaction, so none is open during network I/O.
     * Outcomes are recorded for every row even when one of those writes fails (that failure is
     * rethrown afterwards), so a database error cannot leave delivered rows PROCESSING to be sent
     * again by the stale-claim recovery.
     *
     * @return how many messages the mail server accepted: 0 when none was handed over (every claim
     *     was lost meanwhile, no message could be built) or the server took none, so the caller can
     *     tell a run that reached the transport from one that never contacted it
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public int process(List<Claim> claims) {
        if (claims.isEmpty()) {
            return 0;
        }
        List<Delivery> deliveries = readTransaction.execute(status -> {
            Map<Long, NotificationOutbox> rows = new HashMap<>();
            for (NotificationOutbox row :
                    outboxRepository.findAllById(claims.stream().map(Claim::id).toList())) {
                rows.put(row.getId(), row);
            }
            List<Delivery> owned = new ArrayList<>(claims.size());
            for (Claim claim : claims) {
                Delivery delivery = snapshot(claim, rows.get(claim.id()));
                if (delivery != null) {
                    owned.add(delivery);
                }
            }
            return owned;
        });
        if (deliveries == null || deliveries.isEmpty()) {
            return 0;
        }
        Map<Long, RuntimeException> failed;
        try {
            failed = gateway.sendAll(deliveries.stream().map(Delivery::message).toList());
        } catch (TransportUnavailableException e) {
            returnWithoutAttempt(deliveries, e.rejectedBeforeSending());
            throw e;
        } catch (RuntimeException e) {
            failed = new HashMap<>();
            for (Delivery delivery : deliveries) {
                failed.put(delivery.claim().id(), e);
            }
        }
        RuntimeException recordFailure = null;
        int accepted = 0;
        for (Delivery delivery : deliveries) {
            RuntimeException cause = failed.get(delivery.claim().id());
            if (cause == null) {
                accepted++;
            }
            if (cause != null) {
                logger.warn(
                        "Dispatch failed for outbox id={} ({})",
                        delivery.claim().id(),
                        cause.getClass().getSimpleName());
            }
            try {
                outcomeTransaction.executeWithoutResult(status -> recordOutcome(delivery, cause == null));
            } catch (RuntimeException e) {
                if (recordFailure == null) {
                    recordFailure = e;
                } else {
                    recordFailure.addSuppressed(e);
                }
            }
        }
        if (recordFailure != null) {
            throw recordFailure;
        }
        return accepted;
    }

    /**
     * The transport was never reached: nothing was delivered and no message is at fault, so each
     * claim goes back to PENDING with its retry count unchanged; a message that could not even be
     * built still counts. Every row is attempted even if one write fails; a row whose write failed
     * stays PROCESSING and the stale-claim recovery counts it later. The caller rethrows the
     * transport failure, so a write failure here is only logged.
     */
    private void returnWithoutAttempt(List<Delivery> deliveries, Map<Long, RuntimeException> rejectedBeforeSending) {
        for (Delivery delivery : deliveries) {
            Claim claim = delivery.claim();
            try {
                if (rejectedBeforeSending.containsKey(claim.id())) {
                    outcomeTransaction.executeWithoutResult(status -> recordOutcome(delivery, false));
                } else {
                    outcomeTransaction.executeWithoutResult(status ->
                            outboxRepository.releaseIfClaimed(claim.id(), claim.claimedBy(), claim.claimedAt()));
                }
            } catch (RuntimeException e) {
                logger.warn(
                        "Could not return outbox id={} after a transport failure ({})",
                        claim.id(),
                        e.getClass().getSimpleName());
            }
        }
    }

    private @Nullable Delivery snapshot(Claim claim, @Nullable NotificationOutbox row) {
        Long id = claim.id();
        if (row == null) {
            logger.warn("Outbox id={} no longer exists; skipping.", id);
            return null;
        }
        if (!"PROCESSING".equals(row.getStatus())
                || claim.claimedBy() == null
                || claim.claimedAt() == null
                || !claim.claimedBy().equals(row.getClaimedBy())
                || !claim.claimedAt().equals(row.getClaimedAt())) {
            logger.warn("Outbox id={} is no longer owned by this claim; skipping.", id);
            return null;
        }
        return new Delivery(
                claim,
                row.getRetryCount(),
                new NotificationGateway.Message(id, row.getRecipient(), row.getType(), row.getMessage()));
    }

    /** A message nobody will send any more: the one delivery failure an operator has to act on. */
    void abandoned(Long outboxId, int attempts) {
        logger.error("Outbox id={} abandoned after {} attempts", outboxId, attempts);
        abandoned.increment();
    }

    private void recordOutcome(Delivery delivery, boolean delivered) {
        Claim claim = delivery.claim();
        int updated;
        if (delivered) {
            updated = outboxRepository.markSentIfClaimed(claim.id(), claim.claimedBy(), claim.claimedAt());
        } else {
            int retries = Math.min(delivery.retryCount() + 1, OutboxBackoff.MAX_ATTEMPTS);
            Instant next =
                    Instant.now(clock).plus(OutboxBackoff.delayAfter(retries)).truncatedTo(ChronoUnit.MILLIS);
            updated = outboxRepository.markFailedIfClaimed(
                    claim.id(), claim.claimedBy(), claim.claimedAt(), retries, next);
            if (updated > 0 && retries >= OutboxBackoff.MAX_ATTEMPTS) {
                abandoned(claim.id(), retries);
            }
        }
        if (updated == 0) {
            logger.warn(
                    "Outbox id={} was reclaimed while being sent; outcome ({}) discarded.",
                    claim.id(),
                    delivered ? "SENT" : "FAILED");
        }
    }
}
