package com.example.taskflow.notification;

import com.example.taskflow.auth.EmailVerificationCodeIssuedEvent;
import com.example.taskflow.notification.internal.NotificationOutboxRepository;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * E-mails the verification code of a new or not yet verified customer account (issue #215, ADR-025)
 * through the outbox, in the transaction that stored the code's hash, so the code is sent if and only
 * if it was saved. The relay delivers it like every other message.
 *
 * <p>A failed write is logged, not thrown. It still marks the code's transaction rollback-only (the
 * repository joins it), so the code is not stored either; registration catches that and answers as
 * usual, and the customer asks for a new code.
 */
@Component
class VerificationCodeNotifier {

    private static final Logger logger = LoggerFactory.getLogger(VerificationCodeNotifier.class);

    private final NotificationOutboxRepository outboxRepository;
    private final Clock clock;

    VerificationCodeNotifier(NotificationOutboxRepository outboxRepository, Clock clock) {
        this.outboxRepository = outboxRepository;
        this.clock = clock;
    }

    static String message(String code, long validMinutes) {
        return "Subject: Your verification code - Enter " + code + " to confirm your email address. "
                + "The code expires in " + validMinutes + " minutes. If you did not create an account, "
                + "ignore this message: nobody can see your bookings without this code.";
    }

    @EventListener
    void onCodeIssued(EmailVerificationCodeIssuedEvent event) {
        try {
            String recipient = event.email().replace("\n", "").replace("\r", "");
            LocalDateTime now = LocalDateTime.now(clock).truncatedTo(ChronoUnit.MILLIS);
            outboxRepository.save(new NotificationOutbox(
                    recipient, "EMAIL", message(event.code(), event.validMinutes()), now, "PENDING"));
        } catch (RuntimeException e) {
            // The class only: the message of a persistence error can contain the address.
            logger.warn(
                    "Could not enqueue the verification code ({})", e.getClass().getSimpleName());
        }
    }
}
