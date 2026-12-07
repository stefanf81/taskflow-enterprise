package com.example.taskflow.appointment;

import java.util.Locale;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Serialises booking transactions for one e-mail address across every replica: the per-address cap
 * is a read-check-insert, and {@link EmailLockStripes} only serialises the attempts of one JVM.
 * On PostgreSQL this is a transaction-scoped advisory lock on the normalised address, released at
 * commit or rollback; elsewhere (H2: dev and most tests, always one JVM) it does nothing and the
 * JVM stripe is the whole guard.
 *
 * <p>Taken first in the booking transaction, before the barber locks, so the lock order is always
 * address then barbers. A healthy booking holds it for milliseconds; the JVM stripe in front of it
 * means only attempts on other replicas ever wait here.
 */
@Component
class BookingEmailLock {

    /** Keeps these keys apart from any other advisory lock the application might take. */
    static final String KEY_PREFIX = "booking-email:";

    private final @Nullable JdbcTemplate jdbc;
    private volatile @Nullable Boolean postgres;

    @Autowired
    BookingEmailLock(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private BookingEmailLock() {
        this.jdbc = null;
        this.postgres = false;
    }

    /** No database lock: unit tests that run the booking service without a database. */
    static BookingEmailLock inJvmOnly() {
        return new BookingEmailLock();
    }

    /** Must be called inside the booking transaction; the lock ends with it. */
    void lockForCurrentTransaction(String email) {
        if (jdbc == null || !isPostgres(jdbc)) {
            return;
        }
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", rs -> null, KEY_PREFIX + key(email));
    }

    static String key(@Nullable String email) {
        return email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
    }

    private boolean isPostgres(JdbcTemplate jdbc) {
        Boolean known = postgres;
        if (known == null) {
            known = "PostgreSQL".equalsIgnoreCase(jdbc.execute((ConnectionCallback<String>)
                    connection -> connection.getMetaData().getDatabaseProductName()));
            postgres = known;
        }
        return known;
    }
}
