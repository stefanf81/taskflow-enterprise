package com.example.taskflow.appointment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.example.taskflow.core.SchedulerProperties;
import com.example.taskflow.testsupport.MutableTestClock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = {"app.booking.require-email-verification=true", "app.rate-limit.enabled=false"})
@AutoConfigureMockMvc
@Import(BookingEmailVerificationPostgresIntegrationTest.ClockConfig.class)
class BookingEmailVerificationPostgresIntegrationTest {
    private static final Instant START = Instant.parse("2030-05-13T08:00:00.123456Z");
    private static final Pattern CODE = Pattern.compile("Enter ([A-Za-z0-9_-]{16})");

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableTestClock bookingEmailTestClock() {
            return new MutableTestClock(START);
        }
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MockMvc mvc;

    @Autowired
    private MutableTestClock clock;

    @Autowired
    private BookingEmailVerification verification;

    @Autowired
    private ApplicationEventPublisher events;

    @Autowired
    private SchedulerProperties schedulers;

    @Autowired
    private PlatformTransactionManager transactions;

    @BeforeEach
    void resetClock() {
        clock.set(START);
    }

    @Test
    void expiredProofRequiresANewCodeEvenForAnAlreadyCommittedBooking() throws Exception {
        String email = "replay@example.test";
        String key = "pg-guest-replay";
        book(email, key, null).andExpect(status().is(428));
        book(email, key, "1234567890123456").andExpect(status().is(428));
        assertThat(outboxCount(email)).isEqualTo(1);
        assertThat(bookingCount(email)).isZero();
        String code = latestCode(email);
        book(email, key, code).andExpect(status().isCreated());

        clock.advance(Duration.ofHours(24));
        book(email, key, code).andExpect(status().is(428));
        String replacement = latestCode(email);
        assertThat(replacement).isNotEqualTo(code);
        book(email, key, code).andExpect(status().is(428));
        book(email, key, replacement)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.customerEmail").value(email));
        assertThat(bookingCount(email)).isEqualTo(1);
    }

    @Test
    void resendRequeuesTheSameCodeAfterCooldownAndStopsAtTheLimit() {
        String email = "resend@example.test";
        assertThat(verification.confirmOrSend(email, null)).isFalse();
        String code = latestCode(email);
        jdbc.update("UPDATE notification_outbox SET status = 'SENT' WHERE recipient = ?", email);
        clock.advance(Duration.ofMinutes(5).minusMillis(1));
        assertThat(verification.confirmOrSend(email, null)).isFalse();
        assertThat(mailStatus(email)).isEqualTo("SENT");

        clock.advance(Duration.ofMillis(1));
        assertThat(verification.confirmOrSend("RESEND@example.test", null)).isFalse();
        assertThat(mailStatus(email)).isEqualTo("PENDING");
        jdbc.update("UPDATE notification_outbox SET status = 'FAILED', retry_count = 10 WHERE recipient = ?", email);
        clock.advance(Duration.ofMinutes(5));
        assertThat(verification.confirmOrSend(email, null)).isFalse();
        assertThat(mailStatus(email)).isEqualTo("PENDING");
        jdbc.update("UPDATE notification_outbox SET status = 'SENT' WHERE recipient = ?", email);
        clock.advance(Duration.ofMinutes(5));
        assertThat(verification.confirmOrSend(email, null)).isFalse();
        assertThat(mailStatus(email)).isEqualTo("SENT");
        assertThat(outboxCount(email)).isEqualTo(1);
        assertThat(latestCode(email)).isEqualTo(code);
        assertThat(verification.confirmOrSend(email, code)).isTrue();
    }

    @Test
    void postgresSerializesChallengeIssuanceAcrossIndependentServiceInstances() throws Exception {
        String email = "concurrent@example.test";
        var replica =
                new BookingEmailVerification(jdbc, new BookingEmailLock(jdbc), events, clock, schedulers, transactions);
        var ready = new CountDownLatch(2);
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> requestConcurrently(verification, email, ready));
            var second = executor.submit(() -> requestConcurrently(replica, "CONCURRENT@example.test", ready));
            assertThat(first.get(10, TimeUnit.SECONDS)).isFalse();
            assertThat(second.get(10, TimeUnit.SECONDS)).isFalse();
        }
        assertThat(outboxCount(email)).isEqualTo(1);
        assertThat(replica.confirmOrSend(email, latestCode(email))).isTrue();
    }

    @Test
    void rollbackDoesNotLeaveAChallengeWithoutItsMail() {
        String email = "rollback@example.test";
        new TransactionTemplate(transactions).executeWithoutResult(status -> {
            assertThat(verification.confirmOrSend(email, null)).isFalse();
            assertThat(outboxCount(email)).isEqualTo(1);
            status.setRollbackOnly();
        });
        assertThat(outboxCount(email)).isZero();
        assertThat(verification.confirmOrSend(email, null)).isFalse();
        assertThat(outboxCount(email)).isEqualTo(1);
    }

    private static boolean requestConcurrently(BookingEmailVerification service, String email, CountDownLatch ready)
            throws InterruptedException {
        ready.countDown();
        assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
        return service.confirmOrSend(email, null);
    }

    private ResultActions book(String email, String key, String code) throws Exception {
        var request = post("/api/v1/appointments")
                .contentType(MediaType.APPLICATION_JSON)
                .header("Idempotency-Key", key)
                .content("""
                        {"customerName":"Guest","customerEmail":"%s","customerPhone":"555-0123",
                         "barberName":"No Preference (First Available)","serviceType":"Classic Haircut",
                         "bookingDate":"2030-05-16","bookingTime":"10:00"}
                        """.formatted(email));
        if (code != null) {
            request.header("X-Booking-Email-Code", code);
        }
        return mvc.perform(request);
    }

    private int bookingCount(String email) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM appointments WHERE customer_email = ?", Integer.class, email);
    }

    private int outboxCount(String email) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM notification_outbox WHERE lower(recipient) = ?", Integer.class, email);
    }

    private String latestCode(String email) {
        String message = jdbc.queryForObject("""
                SELECT message FROM notification_outbox WHERE lower(recipient) = ?
                AND message LIKE 'Subject: Your booking code - %' ORDER BY id DESC LIMIT 1
                """, String.class, email);
        var match = CODE.matcher(message);
        assertThat(match.find()).isTrue();
        return match.group(1);
    }

    private String mailStatus(String email) {
        return jdbc.queryForObject("SELECT status FROM notification_outbox WHERE recipient = ?", String.class, email);
    }
}
