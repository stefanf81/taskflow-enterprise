package com.example.taskflow.notification;

import com.example.taskflow.appointment.BookingEmailCodeIssuedEvent;
import com.example.taskflow.appointment.BookingEmailCodeResendRequestedEvent;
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

    static String message(EmailVerificationCodeIssuedEvent event) {
        String recovery = event.recoveryCode();
        String recoveryInstructions = recovery == null
                ? ""
                : "\n\nIf the short code doesn't work, sign in on the website with the account you registered "
                        + "and enter this recovery code: " + recovery + "\n"
                        + "Keep this email: requesting a new short code does not replace your recovery code.";
        return "Subject: Your verification code - Enter " + event.code() + " to confirm your email address. "
                + "The code expires in " + event.validMinutes() + " minutes. If you did not create an account, "
                + "ignore this message: nobody can see your bookings without verification." + recoveryInstructions;
    }

    @EventListener
    void onCodeIssued(EmailVerificationCodeIssuedEvent event) {
        try {
            String recipient = event.email().replace("\n", "").replace("\r", "");
            LocalDateTime now = LocalDateTime.now(clock).truncatedTo(ChronoUnit.MILLIS);
            var mail = new NotificationOutbox(recipient, "EMAIL", message(event), now, "PENDING");
            mail.markSensitive();
            outboxRepository.save(mail);
        } catch (RuntimeException e) {
            // The class only: the message of a persistence error can contain the address.
            logger.warn(
                    "Could not enqueue the verification code ({})", e.getClass().getSimpleName());
        }
    }

    @EventListener
    void onBookingCodeIssued(BookingEmailCodeIssuedEvent event) {
        LocalDateTime now = LocalDateTime.now(clock).truncatedTo(ChronoUnit.MILLIS);
        var mail = new NotificationOutbox(
                event.email(),
                "EMAIL",
                "Subject: Your booking code - Enter " + event.code()
                        + " to confirm your email and continue booking. The code is valid for 24 hours. "
                        + "If you did not request a booking, ignore this email.",
                now,
                "PENDING");
        mail.setExpiresAt(event.expiresAt());
        mail.markSensitive();
        outboxRepository.save(mail);
    }

    @EventListener
    void onBookingCodeResendRequested(BookingEmailCodeResendRequestedEvent event) {
        // The challenge stores epoch milliseconds; historical outbox timestamps keep fractions.
        outboxRepository.requeueBookingVerification(
                event.email(), event.expiresAt(), event.expiresAt().plusMillis(1));
    }
}
