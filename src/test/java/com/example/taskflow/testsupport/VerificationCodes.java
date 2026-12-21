package com.example.taskflow.testsupport;

import com.example.taskflow.notification.NotificationOutbox;
import com.example.taskflow.notification.internal.NotificationOutboxRepository;
import java.util.Comparator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Reads the e-mailed verification code (issue #215, ADR-025) back from the notification outbox. */
public final class VerificationCodes {

    /** How the code e-mail starts (VerificationCodeNotifier). */
    public static final String SUBJECT = "Subject: Your verification code";

    private static final Pattern CODE = Pattern.compile("Enter (\\d{6}) to confirm");

    private VerificationCodes() {}

    /** The most recent code e-mailed to {@code email}. */
    public static String latestFor(NotificationOutboxRepository outbox, String email) {
        NotificationOutbox mail = outbox.findAll().stream()
                .filter(o -> email.equalsIgnoreCase(o.getRecipient()) && isVerificationCode(o))
                .max(Comparator.comparing(NotificationOutbox::getId))
                .orElseThrow(() -> new AssertionError("No verification code was e-mailed to " + email));
        Matcher matcher = CODE.matcher(mail.getMessage());
        if (!matcher.find()) {
            throw new AssertionError("No code in: " + mail.getMessage());
        }
        return matcher.group(1);
    }

    public static boolean isVerificationCode(NotificationOutbox mail) {
        return mail.getMessage() != null && mail.getMessage().startsWith(SUBJECT);
    }
}
