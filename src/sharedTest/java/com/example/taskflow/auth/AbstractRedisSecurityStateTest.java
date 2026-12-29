package com.example.taskflow.auth;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.example.taskflow.TaskflowApplication;
import com.example.taskflow.core.RedisTestSupport;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/**
 * The Redis-backed denylist and login throttle against a real Redis. Two instances with their own
 * connection factories are two replicas; the last test boots two complete applications on one Redis.
 * Every test uses fresh ids, so a shared scratch server is fine; nothing is flushed.
 */
abstract class AbstractRedisSecurityStateTest {

    protected abstract String redisUrl();

    private LettuceConnectionFactory factoryA;
    private LettuceConnectionFactory factoryB;
    private StringRedisTemplate redisA;
    private StringRedisTemplate redisB;
    private final List<String> keysToDelete = new ArrayList<>();

    @BeforeEach
    void connect() {
        factoryA = RedisTestSupport.connect(redisUrl());
        factoryB = RedisTestSupport.connect(redisUrl());
        redisA = new StringRedisTemplate(factoryA);
        redisB = new StringRedisTemplate(factoryB);
    }

    @AfterEach
    void disconnect() {
        if (!keysToDelete.isEmpty()) {
            redisA.delete(keysToDelete);
        }
        RequestContextHolder.resetRequestAttributes();
        factoryA.destroy();
        factoryB.destroy();
    }

    private String freshJti() {
        String jti = UUID.randomUUID().toString();
        keysToDelete.add(RedisTokenRevocationStore.key(jti));
        return jti;
    }

    @Test
    void aRevocationOnOneReplicaIsEnforcedByAnotherWithATtlOfTheTokensLifetime() {
        TokenRevocationList replicaA = new TokenRevocationList(null, new RedisTokenRevocationStore(redisA));
        TokenRevocationList replicaB = new TokenRevocationList(null, new RedisTokenRevocationStore(redisB));
        String jti = freshJti();
        assertFalse(replicaB.rejects(jti));

        replicaA.revoke(jti, Instant.now().plusSeconds(120));

        assertTrue(replicaB.rejects(jti), "visible to the other replica");
        assertFalse(replicaB.rejects(freshJti()), "other tokens unaffected");
        Long ttl = redisA.getExpire(RedisTokenRevocationStore.key(jti), TimeUnit.MILLISECONDS);
        assertNotNull(ttl);
        assertTrue(ttl > 110_000 && ttl <= 120_000, "TTL = remaining token lifetime: " + ttl);
        // A restarted replica (fresh in-memory state) still denies it.
        assertTrue(new TokenRevocationList(null, new RedisTokenRevocationStore(redisB)).rejects(jti));
    }

    /**
     * Replica B caches "not revoked" under the current revocation generation. Replica A's revocation
     * bumps the generation atomically with the denylist entry; B is not subscribed here, so the
     * announcement is lost, and B still denies the token after its next generation read (§82).
     */
    @Test
    void aCachedNotRevokedIsDroppedAtTheNextGenerationReadWithoutTheAnnouncement() throws Exception {
        TokenRevocationList replicaA = new TokenRevocationList(null, new RedisTokenRevocationStore(redisA));
        TokenRevocationList replicaB = new TokenRevocationList(null, new RedisTokenRevocationStore(redisB));
        replicaB.readGenerationWith(Runnable::run);
        String jti = freshJti();
        assertFalse(replicaB.rejects(jti));
        assertEquals(1, replicaB.notRevokedCount(), "cached under the current generation");
        String before = redisA.opsForValue().get(RedisTokenRevocationStore.GENERATION_KEY);

        replicaA.revoke(jti, Instant.now().plusSeconds(120));

        long bumped = Long.parseLong(redisA.opsForValue().get(RedisTokenRevocationStore.GENERATION_KEY));
        assertEquals((before == null ? 0 : Long.parseLong(before)) + 1, bumped, "one increment per write");
        Thread.sleep(TokenRevocationList.GENERATION_READ_MILLIS + 50);
        assertTrue(replicaB.rejects(jti));
    }

    @Test
    void aRestoreWritesEveryRevocationBackInPipelinedBatchesWithItsRemainingLifetime() {
        TokenRevocationList restarted = new TokenRevocationList(null, new RedisTokenRevocationStore(redisA));
        List<RevokedToken> stored = new ArrayList<>();
        for (int i = 0; i < RedisTokenRevocationStore.WRITE_BATCH + 20; i++) {
            stored.add(new RevokedToken(freshJti(), Instant.now().plusSeconds(120)));
        }
        RevokedToken almostExpired = new RevokedToken(freshJti(), Instant.now().plusMillis(500));
        stored.add(almostExpired);

        assertTrue(restarted.restore(stored) == stored.size());

        TokenRevocationList other = new TokenRevocationList(null, new RedisTokenRevocationStore(redisB));
        assertTrue(other.rejects(stored.getFirst().getJti()), "first batch written");
        assertTrue(
                other.rejects(
                        stored.get(RedisTokenRevocationStore.WRITE_BATCH + 5).getJti()),
                "second batch written");
        Long ttl =
                redisA.getExpire(RedisTokenRevocationStore.key(stored.getFirst().getJti()), TimeUnit.MILLISECONDS);
        assertTrue(ttl != null && ttl > 110_000 && ttl <= 120_000, "TTL = remaining token lifetime: " + ttl);
        Long floor = redisA.getExpire(RedisTokenRevocationStore.key(almostExpired.getJti()), TimeUnit.MILLISECONDS);
        assertTrue(floor != null && floor > 4_000 && floor <= RedisTokenRevocationStore.MIN_TTL_MILLIS, "ttl=" + floor);
    }

    @Test
    void anAlmostExpiredTokenGetsTheMinimumTtlNeverNone() {
        TokenRevocationList replicaA = new TokenRevocationList(null, new RedisTokenRevocationStore(redisA));
        String jti = freshJti();

        replicaA.revoke(jti, Instant.now().plusMillis(500));

        Long ttl = redisA.getExpire(RedisTokenRevocationStore.key(jti), TimeUnit.MILLISECONDS);
        assertTrue(ttl != null && ttl > 4_000 && ttl <= RedisTokenRevocationStore.MIN_TTL_MILLIS, "ttl=" + ttl);
    }

    @Test
    void aRevocationIsRepublishedOnTheOtherReplicaSoItsAdminStreamsCloseAndItDoesNotEcho() throws Exception {
        List<Object> eventsA = Collections.synchronizedList(new ArrayList<>());
        List<Object> eventsB = Collections.synchronizedList(new ArrayList<>());
        TokenRevocationList replicaA = new TokenRevocationList(eventsA::add, new RedisTokenRevocationStore(redisA));
        TokenRevocationList replicaB = new TokenRevocationList(eventsB::add, new RedisTokenRevocationStore(redisB));
        RedisMessageListenerContainer containerA = subscribe(factoryA, replicaA);
        RedisMessageListenerContainer containerB = subscribe(factoryB, replicaB);
        try {
            String jti = freshJti();
            replicaA.revoke(jti, Instant.now().plusSeconds(60));

            awaitTrue(() -> eventsB.contains(new TokenRevokedEvent(jti)), "replica B re-published the revocation");
            Thread.sleep(300); // give an echo the chance to arrive
            assertEquals(List.of(new TokenRevokedEvent(jti)), List.copyOf(eventsA), "A saw only its own local event");
            assertEquals(List.of(new TokenRevokedEvent(jti)), List.copyOf(eventsB), "B published it exactly once");
        } finally {
            containerA.destroy();
            containerB.destroy();
        }
    }

    private static RedisMessageListenerContainer subscribe(LettuceConnectionFactory factory, TokenRevocationList list)
            throws Exception {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(factory);
        container.setAutoStartup(false);
        container.addMessageListener(
                (message, pattern) -> list.onRemoteRevocation(new String(message.getBody(), StandardCharsets.UTF_8)),
                new ChannelTopic(RedisTokenRevocationStore.CHANNEL));
        container.afterPropertiesSet();
        RevocationChannelSubscriber subscriber = new RevocationChannelSubscriber(container, 100);
        subscriber.subscribeUntilListening();
        assertTrue(subscriber.isListening());
        return container;
    }

    @Test
    void loginFailuresAreCountedOnceForAllReplicasAndASuccessResetsThemEverywhere() {
        asClient("203.0.113.7");
        String user = "user-" + UUID.randomUUID() + "@example.com";
        keysToDelete.add(RedisLoginFailureCounter.key(user + "|203.0.113.7"));
        LoginAttemptLimiter replicaA = new LoginAttemptLimiter(3, 300, new RedisLoginFailureCounter(redisA));
        LoginAttemptLimiter replicaB = new LoginAttemptLimiter(3, 300, new RedisLoginFailureCounter(redisB));

        replicaA.recordFailure(user);
        replicaB.recordFailure(user);
        assertDoesNotThrow(() -> replicaA.checkAllowed(user));
        replicaA.recordFailure(user);

        TooManyLoginAttemptsException onB = assertThrows(
                TooManyLoginAttemptsException.class,
                () -> replicaB.checkAllowed(user),
                "3 failures over two replicas reach the limit of 3");
        long retryAfter = Long.parseLong(onB.getHeaders().getFirst("Retry-After"));
        assertTrue(retryAfter > 290 && retryAfter <= 300, "Retry-After from the shared window: " + retryAfter);
        Long ttl = redisA.getExpire(RedisLoginFailureCounter.key(user + "|203.0.113.7"), TimeUnit.MILLISECONDS);
        assertTrue(ttl != null && ttl > 0 && ttl <= 300_000, "the window key has a TTL: " + ttl);

        replicaB.recordSuccess(user);
        assertDoesNotThrow(() -> replicaA.checkAllowed(user), "a success on B clears the window for A");
        assertFalse(Boolean.TRUE.equals(redisA.hasKey(RedisLoginFailureCounter.key(user + "|203.0.113.7"))));
    }

    @Test
    void aWindowKeyThatLostItsTtlGetsOneOnTheNextFailure() {
        String accountKey = "user-" + UUID.randomUUID() + "|";
        String key = RedisLoginFailureCounter.key(accountKey);
        keysToDelete.add(key);
        redisA.opsForValue().set(key, "4"); // no TTL, e.g. written by hand

        assertEquals(5, new RedisLoginFailureCounter(redisA).increment(accountKey, 60_000));

        Long ttl = redisA.getExpire(key, TimeUnit.MILLISECONDS);
        assertTrue(ttl != null && ttl > 0 && ttl <= 60_000, "ttl=" + ttl);
    }

    /**
     * Two complete backends (same RSA key pair, one Redis, one database): a token logged out on
     * replica A is refused by replica B, and failed logins on both add up. The replicas share the
     * database like production's PostgreSQL: every access token names its refresh session
     * (ADR-023), which lives there, so a replica with a database of its own would refuse it.
     */
    @Test
    void twoApplicationReplicasShareLogoutAndTheLoginThrottle() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(SecurityConfig.MIN_RSA_KEY_BITS);
        KeyPair keys = generator.generateKeyPair();
        String databaseUrl = "jdbc:h2:mem:replicas-" + UUID.randomUUID() + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1";
        String[] args = replicaArgs(keys, databaseUrl);
        try (ConfigurableApplicationContext a = new SpringApplicationBuilder(TaskflowApplication.class).run(args);
                ConfigurableApplicationContext b = new SpringApplicationBuilder(TaskflowApplication.class).run(args)) {
            for (ConfigurableApplicationContext replica : List.of(a, b)) {
                assertEquals(databaseUrl, replica.getEnvironment().getProperty("spring.datasource.url"));
                try (var connection = replica.getBean(DataSource.class).getConnection()) {
                    // H2's metadata omits URL options. Check the actual database, not just configuration.
                    assertEquals(
                            databaseUrl.split(";")[0], connection.getMetaData().getURL());
                }
            }
            String baseA = "http://127.0.0.1:" + a.getEnvironment().getProperty("local.server.port");
            String baseB = "http://127.0.0.1:" + b.getEnvironment().getProperty("local.server.port");
            HttpClient http = HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(5))
                    .build();

            HttpResponse<String> login = post(
                    http,
                    baseA + "/api/v1/auth/mobile/login",
                    "{\"username\":\"admin\",\"password\":\"admin-password\"}",
                    null);
            assertEquals(200, login.statusCode(), login.body());
            ObjectMapper json = new ObjectMapper();
            String token = json.readTree(login.body()).get("accessToken").asText();
            String jti = json.readTree(Base64.getUrlDecoder().decode(token.split("\\.")[1]))
                    .get("jti")
                    .asText();
            keysToDelete.add(RedisTokenRevocationStore.key(jti));

            assertEquals(200, get(http, baseB + "/api/v1/auth/me", token).statusCode(), "B accepts A's token");
            assertEquals(
                    204, post(http, baseA + "/api/v1/auth/logout", "", token).statusCode());
            // The shared database ends the session too; the denylist entry shows that the logout
            // itself reached the other replicas through Redis.
            assertEquals(Boolean.TRUE, redisB.hasKey(RedisTokenRevocationStore.key(jti)), "denied in Redis");
            assertEquals(401, get(http, baseA + "/api/v1/auth/me", token).statusCode(), "revoked on A");
            assertEquals(401, get(http, baseB + "/api/v1/auth/me", token).statusCode(), "and on B");

            String user = "nobody-" + UUID.randomUUID() + "@example.com";
            keysToDelete.add(RedisLoginFailureCounter.key(user + "|127.0.0.1"));
            String badLogin = "{\"username\":\"" + user + "\",\"password\":\"wrong-password\"}";
            assertEquals(
                    401,
                    post(http, baseA + "/api/v1/auth/login", badLogin, null).statusCode());
            assertEquals(
                    401,
                    post(http, baseB + "/api/v1/auth/login", badLogin, null).statusCode());
            assertEquals(
                    401,
                    post(http, baseA + "/api/v1/auth/login", badLogin, null).statusCode());
            HttpResponse<String> throttled = post(http, baseB + "/api/v1/auth/login", badLogin, null);
            assertEquals(429, throttled.statusCode(), "3 failures across both replicas hit the limit of 3");
            assertTrue(throttled.headers().firstValue("Retry-After").isPresent());
        }
    }

    private String[] replicaArgs(KeyPair keys, String databaseUrl) {
        URI uri = URI.create(redisUrl());
        List<String> args = new ArrayList<>(List.of(
                "--server.port=0",
                "--app.state.store=redis",
                // Disabling cache-load leases must leave Redis-backed security state shared.
                "--app.cache.single-flight.distributed-lease-enabled=false",
                "--spring.cache.type=redis",
                "--spring.data.redis.host=" + uri.getHost(),
                "--spring.data.redis.port=" + uri.getPort(),
                "--app.rsa.private-key="
                        + Base64.getEncoder().encodeToString(keys.getPrivate().getEncoded()),
                "--app.rsa.public-key="
                        + Base64.getEncoder().encodeToString(keys.getPublic().getEncoded()),
                "--spring.datasource.url=" + databaseUrl,
                "--app.schedulers.enabled=false",
                "--app.rate-limit.login-max-failures=3",
                "--management.tracing.sampling.probability=0.0",
                "--spring.main.keep-alive=false"));
        if (uri.getUserInfo() != null) {
            args.add("--spring.data.redis.password="
                    + uri.getUserInfo().substring(uri.getUserInfo().indexOf(':') + 1));
        }
        return args.toArray(String[]::new);
    }

    private static HttpResponse<String> post(HttpClient http, String url, String json, String bearer) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json));
        if (bearer != null) {
            request.header("Authorization", "Bearer " + bearer);
        }
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    private static HttpResponse<String> get(HttpClient http, String url, String bearer) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                .timeout(Duration.ofSeconds(10))
                .header("Authorization", "Bearer " + bearer)
                .GET()
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private static void asClient(String address) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(address);
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
    }

    private static void awaitTrue(java.util.function.BooleanSupplier condition, String message)
            throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (!condition.getAsBoolean()) {
            if (System.nanoTime() > deadline) {
                throw new AssertionError(message);
            }
            Thread.sleep(20);
        }
    }
}
