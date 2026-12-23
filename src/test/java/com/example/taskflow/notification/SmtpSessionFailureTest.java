package com.example.taskflow.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import jakarta.mail.AuthenticationFailedException;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mail.javamail.JavaMailSenderImpl;

/**
 * Failures of the SMTP session itself, with Spring's real sender against a scripted server: which
 * messages were accepted decides what is sent again, and only the real library shows how it reports that.
 */
class SmtpSessionFailureTest {

    private final AtomicInteger accepted = new AtomicInteger();
    private final AtomicInteger logins = new AtomicInteger();
    private volatile int loginsAllowed = Integer.MAX_VALUE;
    private volatile boolean dropAfterEachMessage;
    private volatile boolean answerQuit = true;
    private ServerSocket server;
    private SmtpNotificationGateway gateway;

    @BeforeEach
    void start() throws IOException {
        server = new ServerSocket(0, 10, InetAddress.getLoopbackAddress());
        Thread.ofVirtual().start(() -> {
            while (!server.isClosed()) {
                try (Socket client = server.accept()) {
                    serve(client);
                } catch (IOException e) {
                    // the client left, or the test is over
                }
            }
        });
        var properties = new NotificationSmtpProperties(
                server.getInetAddress().getHostAddress(),
                server.getLocalPort(),
                "bookings@example.com",
                "user",
                "secret",
                false,
                false,
                2000,
                500,
                2000);
        JavaMailSenderImpl sender =
                (JavaMailSenderImpl) new NotificationGatewayConfig.SmtpConfig().notificationMailSender(properties);
        gateway = new SmtpNotificationGateway(sender, properties.from());
    }

    @AfterEach
    void stop() throws IOException {
        server.close();
    }

    @Test
    void aServerThatNeverAnswersQuitStillDeliveredEveryMessage() {
        answerQuit = false;

        assertThat(gateway.sendAll(List.of(message(1), message(2)))).isEmpty();
        gateway.send(message(3));

        assertThat(accepted).hasValue(3);
    }

    @Test
    void aLoginRefusedOnAReconnectFailsOnlyTheMessagesNotYetSent() {
        dropAfterEachMessage = true;
        loginsAllowed = 1;

        Map<Long, RuntimeException> failed = gateway.sendAll(List.of(message(1), message(2), message(3)));

        assertThat(accepted).hasValue(1);
        assertThat(failed.keySet()).containsExactlyInAnyOrder(2L, 3L);
    }

    @Test
    void aLoginRefusedAtOnceIsAnOutageThatCountsNoAttempt() {
        loginsAllowed = 0;

        assertThatThrownBy(() -> gateway.sendAll(List.of(message(1), message(2))))
                .isInstanceOfSatisfying(
                        TransportUnavailableException.class,
                        e -> assertThat(e.rejectedBeforeSending()).isEmpty())
                .hasRootCauseInstanceOf(AuthenticationFailedException.class);
        assertThat(accepted).hasValue(0);
    }

    private static NotificationGateway.Message message(long id) {
        return new NotificationGateway.Message(id, "customer@example.com", "EMAIL", "message " + id);
    }

    private void serve(Socket client) throws IOException {
        var in = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8));
        reply(client, "220 test");
        for (String line = in.readLine(); line != null; line = in.readLine()) {
            String command = line.toUpperCase(java.util.Locale.ROOT);
            if (command.startsWith("EHLO")) {
                reply(client, "250-test\r\n250 AUTH PLAIN");
            } else if (command.startsWith("AUTH")) {
                reply(client, logins.incrementAndGet() <= loginsAllowed ? "235 ok" : "535 refused");
            } else if (command.equals("DATA")) {
                reply(client, "354 go");
                while (!".".equals(in.readLine())) {
                    // the message itself
                }
                accepted.incrementAndGet();
                reply(client, "250 accepted");
                if (dropAfterEachMessage) {
                    return;
                }
            } else if (command.equals("QUIT")) {
                if (answerQuit) {
                    reply(client, "221 bye");
                    return;
                }
            } else {
                reply(client, "250 ok");
            }
        }
    }

    private static void reply(Socket client, String text) {
        try {
            client.getOutputStream().write((text + "\r\n").getBytes(StandardCharsets.UTF_8));
            client.getOutputStream().flush();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
