package com.example.taskflow.notification;

import com.example.taskflow.appointment.AppointmentCancelledEvent;
import com.example.taskflow.appointment.AppointmentDetails;
import com.example.taskflow.appointment.AppointmentRescheduledEvent;
import com.example.taskflow.appointment.AppointmentStatusChangedEvent;
import com.example.taskflow.core.LogSanitizer;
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
 * C3: Enqueues a PENDING notification row whenever an appointment status changes.
 *
 * <p>Kept in the notification slice (it only consumes the appointment slice's
 * {@link AppointmentStatusChangedEvent}, so the dependency stays one-way and the
 * ArchUnit slice-cycle rule is satisfied). The {@link NotificationRelayScheduler}
 * later performs the send and records the truthful outcome.
 */
@Component
public class NotificationOutboxWriter {

    /**
     * Mails per recipient per {@link #GUEST_MAIL_WINDOW} that guest cancels and moves may cause. A guest
     * booking proves nothing about its address, so without a limit anyone could book with a stranger's
     * address and have the shop mail it over and over. Beyond it the cancel or move still goes
     * through, only its mail is left out. Concurrent requests may overshoot it by a few.
     */
    static final int MAX_GUEST_MAILS_PER_WINDOW = 5;

    static final Duration GUEST_MAIL_WINDOW = Duration.ofHours(24);

    /**
     * Opens every guest-triggered mail instead of "Dear (name)": the name is free text typed by
     * whoever made the booking, and must not reach an address they may not own. Also how those mails
     * are recognised when they are counted ({@link #GUEST_MAIL_PATTERN}).
     */
    private static final String GUEST_GREETING = "Hello, your ";

    static final String GUEST_MAIL_PATTERN = "Subject: Appointment % - " + GUEST_GREETING + "%";

    private static final Logger logger = LoggerFactory.getLogger(NotificationOutboxWriter.class);
    private final NotificationOutboxRepository outboxRepository;
    private final Clock clock;

    public NotificationOutboxWriter(NotificationOutboxRepository outboxRepository, Clock clock) {
        this.outboxRepository = outboxRepository;
        this.clock = clock;
    }

    /**
     * Synchronously enqueues an outbox row within the caller's transaction — if the
     * outbox save fails, the entire transaction rolls back atomically.
     */
    @EventListener
    public void handleAppointmentStatusChanged(AppointmentStatusChangedEvent event) {
        AppointmentDetails appointment = event.getAppointment();
        try {
            outboxRepository.deleteUnsentFor(appointment.id(), OutboxBackoff.MAX_ATTEMPTS);
            NotificationOutbox outbox = new NotificationOutbox(
                    safe(appointment.customerEmail()),
                    "EMAIL",
                    buildStatusChangeMessage(appointment),
                    now(),
                    "PENDING");
            outbox.setAppointmentId(appointment.id());
            outboxRepository.save(outbox);
        } catch (RuntimeException e) {
            String safeMsg = LogSanitizer.safeMessage(e);
            logger.error("Failed to enqueue status-change notification: {}", safeMsg);
            // Rethrow so the caller's transaction rolls back (the listener runs synchronously
            // inside it); no booking or status change commits without its notification row.
            // The original error: a temporary database failure must be answered 503, not 500.
            throw e;
        }
    }

    /**
     * Enqueues the cancellation e-mail for guest, customer, admin and barber-unavailable
     * cancellations alike. Same atomicity as the status-change listener: the outbox row is
     * written in the cancelling transaction.
     */
    @EventListener
    public void handleAppointmentCancelled(AppointmentCancelledEvent event) {
        AppointmentDetails appointment = event.appointment();
        try {
            outboxRepository.deleteUnsentFor(appointment.id(), OutboxBackoff.MAX_ATTEMPTS);
            if (event.cancelledBy() == AppointmentCancelledEvent.CancelledBy.GUEST
                    && guestMailLimitReached(appointment)) {
                return;
            }
            NotificationOutbox outbox = new NotificationOutbox(
                    safe(appointment.customerEmail()),
                    "EMAIL",
                    buildCancellationMessage(appointment, event.cancelledBy()),
                    now(),
                    "PENDING");
            outbox.setAppointmentId(appointment.id());
            outboxRepository.save(outbox);
        } catch (RuntimeException e) {
            logger.error("Failed to enqueue cancellation notification: {}", LogSanitizer.safeMessage(e));
            throw e;
        }
    }

    @EventListener
    public void handleAppointmentRescheduled(AppointmentRescheduledEvent event) {
        AppointmentDetails updated = event.appointment();
        boolean byGuest = event.rescheduledBy() == AppointmentRescheduledEvent.RescheduledBy.GUEST;
        try {
            outboxRepository.deleteUnsentFor(updated.id(), OutboxBackoff.MAX_ATTEMPTS);
            if (byGuest && guestMailLimitReached(updated)) {
                return;
            }
            String barber = safe(updated.barberName());
            String service = safe(updated.serviceType());
            String date = updated.bookingDate() != null ? updated.bookingDate().toString() : "";
            String time = safe(updated.bookingTime());
            if (time.length() > 5) {
                time = time.substring(0, 5);
            }
            String message = String.format(
                    "Subject: Appointment RESCHEDULED - %s%s appointment with %s has been moved to %s at %s and is pending confirmation.",
                    greeting(updated, byGuest), service, barber, date, time);
            NotificationOutbox outbox =
                    new NotificationOutbox(safe(updated.customerEmail()), "EMAIL", message, now(), "PENDING");
            outbox.setAppointmentId(updated.id());
            outboxRepository.save(outbox);
        } catch (RuntimeException e) {
            logger.error("Failed to enqueue reschedule notification: {}", LogSanitizer.safeMessage(e));
            throw e;
        }
    }

    /**
     * The shop-zone {@link Clock}, like the relay, reminder and retention schedulers that read and
     * write the same {@code sent_at} column; the JVM zone would skew ordering and the retention
     * cutoff by the zone offset whenever {@code APP_SHOP_TIME_ZONE} is not the container's zone.
     */
    private LocalDateTime now() {
        return LocalDateTime.now(clock).truncatedTo(ChronoUnit.MILLIS);
    }

    private boolean guestMailLimitReached(AppointmentDetails appointment) {
        long sent = outboxRepository.countMailsLike(
                safe(appointment.customerEmail()), GUEST_MAIL_PATTERN, now().minus(GUEST_MAIL_WINDOW));
        if (sent < MAX_GUEST_MAILS_PER_WINDOW) {
            return false;
        }
        logger.warn("Guest mail limit reached; no mail for appointment id={}", appointment.id());
        return true;
    }

    private static String greeting(AppointmentDetails appointment, boolean byGuest) {
        return byGuest ? GUEST_GREETING : "Dear " + safe(appointment.customerName()) + ", your ";
    }

    private static String safe(String value) {
        return value != null ? value.replace("\n", "").replace("\r", "") : "";
    }

    private String buildStatusChangeMessage(AppointmentDetails appointment) {
        String name = safe(appointment.customerName());
        String barber = safe(appointment.barberName());
        String service = safe(appointment.serviceType());
        String date =
                appointment.bookingDate() != null ? appointment.bookingDate().toString() : "";
        String time = safe(appointment.bookingTime());
        String status = safe(appointment.status().name());

        String subject;
        String content;
        if ("APPROVED".equalsIgnoreCase(status)) {
            subject = "Appointment APPROVED";
            content = String.format(
                    "Dear %s, your %s appointment with %s on %s at %s has been APPROVED.",
                    name, service, barber, date, time);
        } else if ("DENIED".equalsIgnoreCase(status)) {
            subject = "Appointment DECLINED";
            content = String.format(
                    "Dear %s, unfortunately we could not accommodate your %s appointment with %s on %s at %s. Please try booking another slot.",
                    name, service, barber, date, time);
        } else if ("CANCELLED".equalsIgnoreCase(status)) {
            // Defensive: cancellations normally arrive as AppointmentCancelledEvent.
            return buildCancellationMessage(appointment, null);
        } else {
            subject = "Appointment Update";
            content = String.format("Dear %s, your appointment status has been updated to: %s.", name, status);
        }
        return "Subject: " + subject + " - " + content;
    }

    private String buildCancellationMessage(
            AppointmentDetails appointment, AppointmentCancelledEvent.CancelledBy cancelledBy) {
        String barber = safe(appointment.barberName());
        String service = safe(appointment.serviceType());
        String date =
                appointment.bookingDate() != null ? appointment.bookingDate().toString() : "";
        String time = safe(appointment.bookingTime());
        if (time.length() > 5) {
            time = time.substring(0, 5);
        }

        String content = String.format(
                "%s%s appointment with %s on %s at %s has been cancelled.",
                greeting(appointment, cancelledBy == AppointmentCancelledEvent.CancelledBy.GUEST),
                service,
                barber,
                date,
                time);
        if (cancelledBy == AppointmentCancelledEvent.CancelledBy.BARBER_UNAVAILABLE) {
            content += String.format(" %s is unavailable at that time. Please book another time.", barber);
        } else if (cancelledBy == AppointmentCancelledEvent.CancelledBy.ADMIN) {
            content +=
                    " The cancellation was made by the shop. Please book another time if you still need an appointment.";
        }
        return "Subject: Appointment CANCELLED - " + content;
    }
}
