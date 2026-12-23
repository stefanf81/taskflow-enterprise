package com.example.taskflow.appointment;

import static org.assertj.core.api.Assertions.assertThat;

import com.example.taskflow.barber.AvailabilityChangedEvent;
import com.example.taskflow.catalog.CatalogService;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.time.Clock;
import java.time.LocalDate;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.cache.CacheManager;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The after-commit eviction still holds its transaction's connection. It must not wait for another
 * request's catalog load: that load may be waiting for a connection, and once every connection is
 * held by such an eviction neither side continues until the pool's timeout (BENCHMARKS.md §102).
 */
@SpringBootTest(
        properties = {
            "app.rate-limit.enabled=false",
            "spring.cache.type=simple",
            "spring.datasource.hikari.maximum-pool-size=2",
            "spring.datasource.hikari.minimum-idle=2",
            "spring.datasource.hikari.connection-timeout=5000"
        })
class AvailabilityEvictionConnectionTest {

    @Autowired
    private CacheManager caches;

    @Autowired
    private CatalogService catalog;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ApplicationEventPublisher events;

    @Autowired
    private PlatformTransactionManager transactions;

    @Autowired
    private Clock clock;

    @Test
    void evictionDoesNotWaitForACatalogLoadThatNeedsItsConnection() throws Exception {
        HikariDataSource hikari = dataSource.unwrap(HikariDataSource.class);
        LocalDate day = LocalDate.now(clock).plusDays(3);
        String key = "Marco-" + day + "-" + catalog.getAllServices().getFirst().durationMinutes();
        caches.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE).put(key, java.util.List.of("09:00"));
        caches.getCache("services").clear();

        CompletableFuture<Integer> visitor;
        try (Connection other = hikari.getConnection()) { // Flyway needs two to start; the test leaves one
            visitor = new TransactionTemplate(transactions).execute(status -> {
                jdbc.queryForObject("select count(*) from barbers", Integer.class); // takes the last connection
                events.publishEvent(AvailabilityChangedEvent.single("Marco", day));
                CompletableFuture<Integer> load = CompletableFuture.supplyAsync(
                        () -> catalog.getAllServices().size());
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(4);
                while (hikari.getHikariPoolMXBean().getThreadsAwaitingConnection() == 0) {
                    assertThat(System.nanoTime())
                            .as("the load asks for a connection")
                            .isLessThan(deadline);
                    Thread.onSpinWait();
                }
                return load;
            });
            // Without the fix the load fails: no connection within the pool's timeout.
            assertThat(visitor.get(10, TimeUnit.SECONDS)).isPositive();
        }
        assertThat(caches.getCache(AppointmentStatsService.BUSY_SLOTS_CACHE).get(key))
                .as("the list for this service length is evicted")
                .isNull();
    }
}
