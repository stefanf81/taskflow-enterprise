package com.example.taskflow.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.example.taskflow.testsupport.PostgresTestServer;
import com.zaxxer.hikari.HikariDataSource;
import java.io.IOException;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.support.ResourcePropertySource;

/**
 * Hibernate logs the driver's message for every failed statement, and PostgreSQL's DETAIL line quotes
 * the row's values. The prod pool settings must keep that line out of the message.
 */
class DatabaseErrorDetailTest {

    @Test
    void prodPoolKeepsRowValuesOutOfConstraintViolationMessages() throws IOException, SQLException {
        assertThat(uniqueViolationMessage(false)).contains("secret@example.com"); // what the driver does by default
        assertThat(uniqueViolationMessage(true)).contains("duplicate key value").doesNotContain("secret@example.com");
    }

    @Test
    void prodPoolKeepsItsSocketTimeoutWithADeploymentJdbcUrl() throws IOException, SQLException {
        try (HikariDataSource pool = new HikariDataSource()) {
            applyProdSettings(pool);
            configureTestConnection(pool);
            try (Connection connection = pool.getConnection()) {
                assertThat(connection.getNetworkTimeout()).isEqualTo(30_000);
            }
        }
    }

    private static String uniqueViolationMessage(boolean prodSettings) throws IOException, SQLException {
        try (HikariDataSource pool = new HikariDataSource()) {
            if (prodSettings) {
                applyProdSettings(pool);
            }
            configureTestConnection(pool);
            try (Connection connection = pool.getConnection();
                    Statement statement = connection.createStatement()) {
                statement.execute("CREATE TEMP TABLE error_detail (email text UNIQUE)");
                statement.execute("INSERT INTO error_detail VALUES ('secret@example.com')");
                return catchThrowableOfType(
                                SQLException.class,
                                () -> statement.execute("INSERT INTO error_detail VALUES ('secret@example.com')"))
                        .getMessage();
            }
        }
    }

    private static void applyProdSettings(HikariDataSource pool) throws IOException {
        StandardEnvironment environment = new StandardEnvironment();
        environment
                .getPropertySources()
                .addFirst(new ResourcePropertySource(new ClassPathResource("application-prod.properties")));
        Binder.get(environment).bind("spring.datasource.hikari", Bindable.ofInstance(pool));
    }

    private static void configureTestConnection(HikariDataSource pool) {
        pool.setMaximumPoolSize(1);
        pool.setMinimumIdle(1);
        pool.setJdbcUrl(PostgresTestServer.jdbcUrl());
        pool.setUsername(PostgresTestServer.user());
        pool.setPassword(PostgresTestServer.password());
    }
}
