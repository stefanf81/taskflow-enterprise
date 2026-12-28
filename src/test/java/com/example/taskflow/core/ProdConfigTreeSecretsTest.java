package com.example.taskflow.core;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.env.ConfigTreePropertySource;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertiesPropertySource;
import org.springframework.core.env.StandardEnvironment;

/**
 * Verifies that the production profile supports mounted Docker/Kubernetes secret files under
 * {@code /run/secrets/} via Spring Boot's {@code configtree:} import, while keeping OS environment
 * variables higher in precedence (for CI and E2E overrides).
 */
class ProdConfigTreeSecretsTest {

    private static Properties loadProdProperties() throws IOException {
        Properties props = new Properties();
        try (InputStream in =
                ProdConfigTreeSecretsTest.class.getClassLoader().getResourceAsStream("application-prod.properties")) {
            assertThat(in).isNotNull();
            props.load(in);
        }
        return props;
    }

    @Test
    void prodProfileImportsOptionalConfigTreeFromRunSecrets() throws IOException {
        assertThat(loadProdProperties().getProperty("spring.config.import"))
                .isEqualTo("optional:configtree:/run/secrets/");
    }

    @Test
    void configTreeSecretsOverrideProdPlaceholdersWithoutEnvVars(@TempDir Path secretsDir) throws IOException {
        Files.writeString(secretsDir.resolve("spring.datasource.password"), "app-db-secret\n");
        Files.writeString(secretsDir.resolve("spring.flyway.password"), "migrator-db-secret\n");
        Files.writeString(secretsDir.resolve("spring.data.redis.password"), "redis-secret\n");
        Files.writeString(secretsDir.resolve("spring.security.user.password"), "admin-secret\n");
        Files.writeString(secretsDir.resolve("app.rsa.private-key"), "rsa-priv-b64\n");
        Files.writeString(secretsDir.resolve("app.rsa.public-key"), "rsa-pub-b64\n");
        Files.writeString(secretsDir.resolve("app.metrics.scrape-token"), "");

        // Mirror Spring Boot's ConfigTreeConfigDataLoader (AUTO_TRIM_TRAILING_NEW_LINE) and
        // precedence: OS env > configtree import > application-prod.properties.
        StandardEnvironment env = new StandardEnvironment();
        env.getPropertySources().remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
        env.getPropertySources()
                .addLast(new ConfigTreePropertySource(
                        "run-secrets", secretsDir, ConfigTreePropertySource.Option.AUTO_TRIM_TRAILING_NEW_LINE));
        env.getPropertySources().addLast(new PropertiesPropertySource("application-prod", loadProdProperties()));

        assertThat(env.getProperty("spring.datasource.password")).isEqualTo("app-db-secret");
        assertThat(env.getProperty("spring.flyway.password")).isEqualTo("migrator-db-secret");
        assertThat(env.getProperty("spring.data.redis.password")).isEqualTo("redis-secret");
        assertThat(env.getProperty("spring.security.user.password")).isEqualTo("admin-secret");
        assertThat(env.getProperty("app.rsa.private-key")).isEqualTo("rsa-priv-b64");
        assertThat(env.getProperty("app.rsa.public-key")).isEqualTo("rsa-pub-b64");
        assertThat(env.getProperty("app.metrics.scrape-token")).isEmpty();

        // Explicit OS env override (as used by docker-compose.e2e.yml) wins over configtree.
        env.getPropertySources()
                .addFirst(new MapPropertySource("os-env", Map.of("spring.security.user.password", "admin-password")));
        assertThat(env.getProperty("spring.security.user.password")).isEqualTo("admin-password");
    }
}
