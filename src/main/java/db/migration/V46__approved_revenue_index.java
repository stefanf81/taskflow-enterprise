package db.migration;

import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

import java.sql.Connection;
import java.sql.Statement;

/**
 * Covering partial index for the admin dashboard's approved-revenue sum.
 *
 * <p>The dashboard stats were one aggregate over every appointment row joined to its service, a
 * sequential scan of the whole table that grows with all history, run again after every booking or
 * status change evicts the cached stats. They are now two queries: the counts per status read
 * {@code idx_appointment_status_date} (index-only), and the revenue reads only APPROVED rows'
 * {@code (service_id, price_at_booking)} from this index. At 300k rows the two read 1,221 buffers
 * instead of 8,936, and took about 54 ms instead of 72 ms (medians, BENCHMARKS.md §90).
 *
 * <p><b>PostgreSQL only.</b> H2 has no partial indexes, and the queries work there without it. Built
 * inside the migration transaction, which blocks writes to {@code appointments} while it builds (well
 * under a second for 300k rows).
 */
public class V46__approved_revenue_index extends BaseJavaMigration {

    @Override
    public void migrate(Context context) throws Exception {
        Connection connection = context.getConnection();
        if (!"PostgreSQL".equalsIgnoreCase(connection.getMetaData().getDatabaseProductName())) {
            return;
        }
        try (Statement statement = connection.createStatement()) {
            statement.execute("CREATE INDEX IF NOT EXISTS idx_appointments_approved_revenue "
                    + "ON appointments (service_id, price_at_booking) WHERE status = 'APPROVED'");
        }
    }
}
