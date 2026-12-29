package com.example.taskflow.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.servlet.http.Cookie;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.temporal.TemporalAdjusters;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfo;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The application's default profile on in-memory H2, the database the Dockerfile's AOT-cache training
 * run and {@code ./gradlew bootRun} boot offline. Every other Spring-context test runs on PostgreSQL
 * (testsupport/PostgresTestDatabases), so this is what keeps the H2 branches of the Java migrations
 * (V21, V25, …) and Hibernate's validation against the H2 schema from breaking the image build
 * unnoticed.
 */
@SpringBootTest(
        properties = {
            "app.rate-limit.enabled=false",
            "app.schedulers.enabled=false",
            "app.booking.require-email-verification=true",
            // Pinned explicitly, so PostgresTestDatabaseEnvironmentPostProcessor leaves it alone.
            "spring.datasource.url=jdbc:h2:mem:h2-default-profile-smoke;MODE=PostgreSQL;DB_CLOSE_DELAY=-1"
        })
@AutoConfigureMockMvc
class H2DefaultProfileSmokeTest {

    @Autowired
    private DataSource dataSource;

    @Autowired
    private Flyway flyway;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MockMvc mvc;

    @Autowired
    private Clock clock;

    @Test
    void defaultProfileMigratesAndValidatesOnH2() throws SQLException {
        try (Connection connection = dataSource.getConnection()) {
            assertThat(connection.getMetaData().getDatabaseProductName()).isEqualTo("H2");
        }
        assertThat(flyway.info().pending()).isEmpty();
        MigrationInfo current = flyway.info().current();
        assertThat(current).isNotNull();
        MigrationInfo[] all = flyway.info().all();
        assertThat(current.getVersion()).isEqualTo(all[all.length - 1].getVersion());
        // The default profile seeds demo data (db/seed), which the training run archives too.
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM barbers", Integer.class))
                .isPositive();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM services WHERE active = TRUE", Integer.class))
                .isPositive();
    }

    @Test
    void bookingWithAnAccessCookieRequiresCsrf() throws Exception {
        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .cookie(adminAccessCookie()))
                .andExpect(status().isForbidden());
    }

    @Test
    void guestEmailChallengeHoldsNoSlotAndCodeIsBoundToTheAddress() throws Exception {
        String email = "booking-proof@example.test";
        String payload = guestBookingPayload(email);

        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andExpect(status().is(428));
        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andExpect(status().is(428));
        assertThat(jdbc.queryForObject(
                        "SELECT COUNT(*) FROM appointments WHERE customer_email = ?", Integer.class, email))
                .isZero();
        String mail =
                jdbc.queryForObject("SELECT message FROM notification_outbox WHERE recipient = ?", String.class, email);
        var code = Pattern.compile("Enter ([A-Za-z0-9_-]{16})").matcher(mail);
        assertThat(code.find()).isTrue();

        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload.replace(email, "different-address@example.test"))
                        .header("X-Booking-Email-Code", code.group(1)))
                .andExpect(status().is(428));
        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload)
                        .header("X-Booking-Email-Code", code.group(1))
                        .header("Idempotency-Key", "booking-email-smoke"))
                .andExpect(status().isCreated());
        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload)
                        .header("X-Booking-Email-Code", code.group(1))
                        .header("Idempotency-Key", "booking-email-smoke"))
                .andExpect(status().isOk());
    }

    @Test
    void adminOutboxShowsDeliveryStatusWithoutVerificationMessageBodies() throws Exception {
        mvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"fullName":"Outbox Customer","email":"outbox-account@example.test",
                                 "password":"customer-pass-888","phone":"555-0123"}
                                """))
                .andExpect(status().isCreated());
        mvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(guestBookingPayload("outbox-guest@example.test")))
                .andExpect(status().is(428));
        jdbc.update("""
                INSERT INTO notification_outbox (recipient, type, message, sent_at, status, sensitive)
                VALUES ('outbox-regular@example.test', 'EMAIL', 'Your booking was approved.',
                        CURRENT_TIMESTAMP, 'SENT', FALSE)
                """);

        mvc.perform(get("/api/v1/notifications").cookie(adminAccessCookie()))
                .andExpect(status().isOk())
                .andExpect(jsonPath(
                        "$[?(@.recipient == 'outbox-account@example.test')].message",
                        contains("Verification message hidden.")))
                .andExpect(jsonPath(
                        "$[?(@.recipient == 'outbox-guest@example.test')].message",
                        contains("Verification message hidden.")))
                .andExpect(jsonPath("$[?(@.recipient == 'outbox-guest@example.test')].status", contains("PENDING")))
                .andExpect(jsonPath(
                        "$[?(@.recipient == 'outbox-regular@example.test')].message",
                        contains("Your booking was approved.")));
    }

    private String guestBookingPayload(String email) {
        return """
                {
                  "customerName": "Guest", "customerEmail": "%s", "customerPhone": "555-0123",
                  "barberName": "No Preference (First Available)", "serviceType": "Classic Haircut",
                  "bookingDate": "%s", "bookingTime": "10:00"
                }
                """.formatted(email, LocalDate.now(clock).with(TemporalAdjusters.next(DayOfWeek.MONDAY)));
    }

    private Cookie adminAccessCookie() throws Exception {
        var access = mvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"username":"admin","password":"admin-password"}
                                """))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getCookie("access_token");
        assertThat(access).isNotNull();
        return access;
    }
}
