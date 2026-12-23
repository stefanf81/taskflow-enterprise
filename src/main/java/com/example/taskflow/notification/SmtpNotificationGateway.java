package com.example.taskflow.notification;

import jakarta.mail.MessagingException;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.mail.MailPreparationException;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;

/** SMTP accepts EMAIL only. Existing outbox content is plain text, never interpreted as HTML. */
final class SmtpNotificationGateway implements NotificationGateway {

    private static final String DEFAULT_SUBJECT = "Appointment notification";
    private final JavaMailSender mailSender;
    private final String from;

    SmtpNotificationGateway(JavaMailSender mailSender, String from) {
        this.mailSender = mailSender;
        this.from = from;
    }

    @Override
    public void send(Message message) {
        try {
            mailSender.send(prepare(message));
        } catch (MailSendException e) {
            if (!onlyTheCloseFailed(e)) {
                throw e;
            }
        }
    }

    /**
     * One SMTP session for the whole list: {@link JavaMailSender#send(MimeMessage...)} connects once
     * and reports the messages it could not send, so a batch pays one TCP/TLS handshake and one
     * authentication instead of one per message. A message that cannot be built (invalid address,
     * header injection) fails alone and is never handed to the transport.
     */
    @Override
    public Map<Long, RuntimeException> sendAll(List<Message> messages) {
        Map<Long, RuntimeException> failed = new LinkedHashMap<>();
        Map<MimeMessage, Long> prepared = new IdentityHashMap<>();
        List<MimeMessage> batch = new ArrayList<>(messages.size());
        for (Message message : messages) {
            try {
                MimeMessage mime = prepare(message);
                prepared.put(mime, message.id());
                batch.add(mime);
            } catch (RuntimeException e) {
                failed.put(message.id(), e);
            }
        }
        if (batch.isEmpty()) {
            return failed;
        }
        try {
            mailSender.send(batch.toArray(MimeMessage[]::new));
        } catch (MailSendException e) {
            if (onlyTheCloseFailed(e)) {
                return failed;
            }
            if (neverConnected(e, batch.size())) {
                throw new TransportUnavailableException(e, failed);
            }
            // Keyed by the message object. A connection that failed part-way lists every message
            // from that point on; the ones before it were accepted.
            Map<Object, Exception> rejected = e.getFailedMessages();
            if (rejected.isEmpty()) {
                batch.forEach(mime -> failed.put(prepared.get(mime), e));
            } else {
                boolean unmappedKey = false;
                for (Map.Entry<Object, Exception> entry : rejected.entrySet()) {
                    Long id = prepared.get(entry.getKey());
                    if (id == null) {
                        unmappedKey = true;
                        break;
                    }
                    Exception cause = entry.getValue();
                    failed.put(id, cause instanceof RuntimeException runtime ? runtime : e);
                }
                if (unmappedKey || failed.isEmpty()) {
                    // Fail closed if a transport wrapper ever keys failedMessages differently, so
                    // undelivered messages are retried rather than silently marked SENT.
                    batch.forEach(mime -> failed.putIfAbsent(prepared.get(mime), e));
                }
            }
        } catch (RuntimeException e) {
            // Any other failure without a per-message account: nothing counts as delivered, and the
            // attempt is counted, so messages that did go out are not sent again without end.
            batch.forEach(mime -> failed.put(prepared.get(mime), e));
        }
        return failed;
    }

    /**
     * Whether every message was accepted and only ending the session failed (the server did not answer
     * QUIT, or dropped the connection). {@code JavaMailSenderImpl} then throws with a cause but without
     * any failed message; treating that as a failure sent every delivered mail of the batch again.
     */
    private static boolean onlyTheCloseFailed(MailSendException e) {
        return e.getCause() != null && e.getFailedMessages().isEmpty();
    }

    /**
     * Whether the transport was never reached. When {@code JavaMailSenderImpl} cannot connect, it
     * lists every message not yet sent under the connection's own exception (a refused login too, see
     * {@link BatchMailSender}) and throws "Mail server
     * connection failed" with that exception as the cause; on the first connect that is the whole
     * batch. A reconnect that fails part-way lists fewer messages, and a message the server rejected
     * carries its own exception: those still count as attempts.
     */
    private static boolean neverConnected(MailSendException e, int batchSize) {
        Throwable cause = e.getCause();
        Map<Object, Exception> rejected = e.getFailedMessages();
        return cause != null
                && rejected.size() == batchSize
                && rejected.values().stream().allMatch(exception -> exception == cause);
    }

    private MimeMessage prepare(Message message) {
        if (!"EMAIL".equals(message.type())) {
            throw new IllegalArgumentException("SMTP gateway supports EMAIL only");
        }
        try {
            var mime = mailSender.createMimeMessage();
            var helper = new MimeMessageHelper(mime, false, StandardCharsets.UTF_8.name());
            helper.setFrom(address(from));
            helper.setTo(address(message.recipient()));
            String subject = DEFAULT_SUBJECT;
            String body = message.content();
            // The historical outbox format embeds a subject before " - "; reminders have no prefix.
            int separator = body.indexOf(" - ");
            if (body.startsWith("Subject: ") && separator > "Subject: ".length()) {
                subject = body.substring("Subject: ".length(), separator);
                body = body.substring(separator + 3);
            }
            if (subject.indexOf('\r') >= 0 || subject.indexOf('\n') >= 0) {
                throw new IllegalArgumentException("Invalid notification subject");
            }
            helper.setSubject(subject);
            helper.setText(body, false);
            mime.setHeader("X-Taskflow-Notification-Id", message.id().toString());
            return mime;
        } catch (MessagingException e) {
            throw new MailPreparationException("Invalid notification email", e);
        }
    }

    private static InternetAddress address(String value) throws MessagingException {
        if (value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0) {
            throw new IllegalArgumentException("Invalid notification address");
        }
        InternetAddress address = new InternetAddress(value, true);
        address.validate();
        return address;
    }
}
