package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The per-address booking lock reaches other database sessions (another replica), not just this
 * JVM, and ends with the booking transaction. Runs on PostgreSQL like every Spring-context test.
 */
@SpringBootTest(properties = {"app.rate-limit.enabled=false"})
class BookingEmailLockIntegrationTest {

    @Autowired
    private BookingEmailLock lock;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private DataSource dataSource;

    @Test
    void anotherSessionCannotTakeTheAddressUntilTheBookingTransactionEnds() {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            lock.lockForCurrentTransaction(" Guest@Example.com ");

            assertFalse(tryLockFromAnotherSession("guest@example.com"), "same address, any spelling");
            assertTrue(tryLockFromAnotherSession("other@example.com"), "other addresses are not blocked");
        });

        assertTrue(tryLockFromAnotherSession("guest@example.com"), "released at commit");
    }

    /** What a booking on another replica would do: its own connection, outside this transaction. */
    private boolean tryLockFromAnotherSession(String email) {
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement =
                        connection.prepareStatement("SELECT pg_try_advisory_xact_lock(hashtextextended(?, 0))")) {
            connection.setAutoCommit(true);
            statement.setString(1, BookingEmailLock.KEY_PREFIX + BookingEmailLock.key(email));
            try (ResultSet rs = statement.executeQuery()) {
                rs.next();
                return rs.getBoolean(1);
            }
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }
}
