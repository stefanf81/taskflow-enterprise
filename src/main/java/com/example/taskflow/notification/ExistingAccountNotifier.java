package com.example.taskflow.notification;

import com.example.taskflow.auth.RegistrationForExistingAccountEvent;
import com.example.taskflow.notification.internal.NotificationOutboxRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Tells the owner of an existing account that someone tried to register with their address
 * (registration itself answers the same for new and existing addresses). At most one such message
 * per address per {@link #THROTTLE}, so repeated registrations cannot flood an inbox.
 *
 * <p>Never fails the request: an exception here would turn the registration answer into a 500 for
 * existing addresses only, which is exactly the difference the uniform answer hides.
 */
@Component
class ExistingAccountNotifier {

    static final Duration THROTTLE = Duration.ofHours(24);
    static final String MESSAGE = "Subject: Your account - Someone tried to create an account with "
            + "this email address, which already has one. If it was you, sign in with your existing "
            + "password. If it was not, you can ignore this message: nothing about your account has changed.";

    private static final Logger logger = LoggerFactory.getLogger(ExistingAccountNotifier.class);

    private final NotificationOutboxRepository outboxRepository;
    private final Clock clock;

    ExistingAccountNotifier(NotificationOutboxRepository outboxRepository, Clock clock) {
        this.outboxRepository = outboxRepository;
        this.clock = clock;
    }

    @EventListener
    void onRegistrationForExistingAccount(RegistrationForExistingAccountEvent event) {
        try {
            String recipient = event.email().replace("\n", "").replace("\r", "");
            LocalDateTime now = LocalDateTime.now(clock).truncatedTo(ChronoUnit.MILLIS);
            if (outboxRepository.existsByRecipientAndMessageAndSentAtAfter(recipient, MESSAGE, now.minus(THROTTLE))) {
                return;
            }
            outboxRepository.save(new NotificationOutbox(recipient, "EMAIL", MESSAGE, now, "PENDING"));
        } catch (RuntimeException e) {
            // The class only: the message of a persistence error can contain the address.
            logger.warn(
                    "Could not enqueue the existing-account notice ({})",
                    e.getClass().getSimpleName());
        }
    }
}
