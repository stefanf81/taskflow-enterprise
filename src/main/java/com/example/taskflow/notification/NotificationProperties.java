package com.example.taskflow.notification;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;
import org.springframework.validation.annotation.Validated;

/**
 * The notification outbox, bound from {@code app.notification.*}.
 *
 * <ul>
 *   <li>{@code retention-days} (default 30): SENT rows older than this are deleted.</li>
 *   <li>{@code retention-cron} (default {@value #DEFAULT_RETENTION_CRON}): when that purge runs. Read
 *       by the {@code @Scheduled} placeholder of {@link NotificationRetentionScheduler}, which uses
 *       the same default.</li>
 *   <li>{@code simulate-failures} (default {@code false}): test/demo switch that treats recipients
 *       starting with "fail" or "invalid" as undeliverable. Must stay off in production.</li>
 *   <li>{@code require-delivery} (default {@code false}; {@code true} in the prod profile): refuse to
 *       start with the simulated gateway. Customers verify their address with an e-mailed code
 *       (ADR-025), so an instance that sends no mail locks every customer out of their bookings.</li>
 * </ul>
 */
@ConfigurationProperties(prefix = "app.notification")
@Validated
record NotificationProperties(
        @Min(1) @DefaultValue("30") int retentionDays,

        @DefaultValue(NotificationProperties.DEFAULT_RETENTION_CRON)
        String retentionCron,

        @DefaultValue("false") boolean simulateFailures,
        @NotNull @DefaultValue("simulated") Gateway gateway,
        @DefaultValue("false") boolean requireDelivery) {

    enum Gateway {
        SIMULATED,
        SMTP
    }

    static final String DEFAULT_RETENTION_CRON = "0 30 3 * * *";
}
