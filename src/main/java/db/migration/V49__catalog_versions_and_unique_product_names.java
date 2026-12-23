package db.migration;

import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

import java.sql.Connection;
import java.sql.Statement;

/**
 * Two admins editing the catalog at once.
 *
 * <ol>
 *   <li>{@code version} on {@code services} and {@code retail_products} (JPA {@code @Version}): an
 *       edit that started from an older version is refused instead of undoing the other one.</li>
 *   <li>Unique product names, case-insensitively. The application checks the name first, but two
 *       requests at once both passed. A product whose name is already taken by a lower id gets its id
 *       appended ("Clay (7)"), so nothing is lost and the owner sees which to rename or delete.</li>
 * </ol>
 *
 * <p>Same dialect handling as V32: an expression index on PostgreSQL, a generated column on H2.
 */
public class V49__catalog_versions_and_unique_product_names extends BaseJavaMigration {

    static final String UNIQUE_INDEX = "uq_retail_products_name_lower";

    @Override
    public void migrate(Context context) throws Exception {
        Connection connection = context.getConnection();
        try (Statement statement = connection.createStatement()) {
            statement.execute("ALTER TABLE services ADD COLUMN version BIGINT DEFAULT 0 NOT NULL");
            statement.execute("ALTER TABLE retail_products ADD COLUMN version BIGINT DEFAULT 0 NOT NULL");

            // name is VARCHAR(100); 75 characters leave room for any id.
            statement.execute("UPDATE retail_products SET name = SUBSTRING(name, 1, 75) || ' (' || CAST(id AS VARCHAR) || ')' "
                    + "WHERE EXISTS (SELECT 1 FROM retail_products k "
                    + "WHERE LOWER(k.name) = LOWER(retail_products.name) AND k.id < retail_products.id)");

            if ("PostgreSQL".equalsIgnoreCase(connection.getMetaData().getDatabaseProductName())) {
                statement.execute("CREATE UNIQUE INDEX " + UNIQUE_INDEX + " ON retail_products (LOWER(name))");
            } else {
                statement.execute("ALTER TABLE retail_products ADD COLUMN name_key VARCHAR(100) AS (LOWER(name))");
                statement.execute("CREATE UNIQUE INDEX " + UNIQUE_INDEX + " ON retail_products (name_key)");
            }
        }
    }
}
