package com.example.taskflow.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.example.taskflow.auth.internal.UserRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.test.web.servlet.MockMvc;

/** Grace 0 over HTTP: an immediate replay counts as reuse. The grace window is tested on the service. */
@SpringBootTest(properties = {"app.rate-limit.enabled=false", "app.auth.refresh.reuse-grace-seconds=0"})
@AutoConfigureMockMvc
class RefreshSessionIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private JdbcTemplate jdbc;

    private final ObjectMapper objectMapper = new ObjectMapper();

    /** A clock the tests move; the service reads it for expiry, grace and cache age. */
    private static final class MutableClock extends Clock {
        private Instant now = Instant.parse("2026-11-06T10:00:00Z");

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    private static final Authentication CUSTOMER = UsernamePasswordAuthenticationToken.authenticated(
            "customer@taskflow.com", null, List.of(new SimpleGrantedAuthority("ROLE_CUSTOMER")));

    private static Jwt tokenOf(RefreshSessionService.Issued session) {
        return Jwt.withTokenValue("t")
                .header("alg", "RS256")
                .subject(session.username())
                .claim(RefreshSessionService.SESSION_CLAIM, session.id())
                .build();
    }

    /**
     * A login whose password was checked just before the account was handed to a new registration
     * (ADR-025) must not open a session on it: that session would survive the new owner's verification.
     */
    @Test
    void aLoginCheckedAgainstAReplacedPasswordOpensNoSession() {
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), new MutableClock(), event -> {});
        AccountUserDetails checked = new AccountUserDetails(
                userRepository.findByEmailIgnoreCase("customer@taskflow.com").orElseThrow());
        Authentication login =
                UsernamePasswordAuthenticationToken.authenticated(checked, null, checked.getAuthorities());
        assertNotNull(service.create(login));

        userRepository.incrementTokenVersion("customer@taskflow.com");

        assertThrows(
                org.springframework.security.authentication.BadCredentialsException.class, () -> service.create(login));
    }

    @Test
    void aReplayWithinTheGraceWindowGetsAnotherCredentialAndKeepsTheFamily() {
        MutableClock clock = new MutableClock();
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, event -> {});
        RefreshSessionService.Issued login = service.create(CUSTOMER);

        RefreshSessionService.Issued first =
                service.rotate(login.refreshToken()).orElseThrow();
        clock.advance(Duration.ofSeconds(20));
        // A second tab (or a retry after a lost response) presents the just-used credential.
        RefreshSessionService.Issued concurrent =
                service.rotate(login.refreshToken()).orElseThrow();

        assertNotEquals(first.refreshToken(), concurrent.refreshToken());
        assertEquals(login.expiresAt(), concurrent.expiresAt(), "the family deadline never moves");
        assertTrue(service.rotate(first.refreshToken()).isPresent());
        assertTrue(service.rotate(concurrent.refreshToken()).isPresent());
        assertFalse(service.validate(tokenOf(login)).hasErrors());
    }

    @Test
    void aReplayAfterTheGraceWindowRevokesTheWholeFamily() {
        MutableClock clock = new MutableClock();
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, event -> {});
        RefreshSessionService.Issued login = service.create(CUSTOMER);
        RefreshSessionService.Issued next = service.rotate(login.refreshToken()).orElseThrow();

        clock.advance(Duration.ofSeconds(31));
        assertTrue(service.rotate(login.refreshToken()).isEmpty());

        assertTrue(service.rotate(next.refreshToken()).isEmpty(), "the successor dies with the family");
        assertTrue(service.validate(tokenOf(login)).hasErrors(), "so do the family's access tokens");
    }

    @Test
    void aGraceWindowCopyDoesNotForkTheFamilyOnceTheClientRenewsAgain() {
        MutableClock clock = new MutableClock();
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, event -> {});
        RefreshSessionService.Issued login = service.create(CUSTOMER);
        RefreshSessionService.Issued client =
                service.rotate(login.refreshToken()).orElseThrow();

        // A copy of the just-used credential is replayed inside the grace window ...
        clock.advance(Duration.ofSeconds(10));
        RefreshSessionService.Issued copy = service.rotate(login.refreshToken()).orElseThrow();
        // ... and the client renews as usual later on, which retires the copy's credential.
        clock.advance(Duration.ofMinutes(15));
        RefreshSessionService.Issued renewed =
                service.rotate(client.refreshToken()).orElseThrow();

        clock.advance(Duration.ofMinutes(15));
        assertTrue(service.rotate(copy.refreshToken()).isEmpty(), "the copy comes back after the grace: reuse");
        assertTrue(service.rotate(renewed.refreshToken()).isEmpty(), "the family is revoked");
        assertTrue(service.validate(tokenOf(login)).hasErrors());
    }

    @Test
    void theClientKeepsTheCopyWhenItsOwnResponseWasLost() {
        MutableClock clock = new MutableClock();
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, event -> {});
        RefreshSessionService.Issued login = service.create(CUSTOMER);
        // The first answer never reached the client, which retries with the same credential.
        RefreshSessionService.Issued lost = service.rotate(login.refreshToken()).orElseThrow();
        clock.advance(Duration.ofSeconds(5));
        RefreshSessionService.Issued kept = service.rotate(login.refreshToken()).orElseThrow();

        clock.advance(Duration.ofMinutes(15));
        RefreshSessionService.Issued renewed =
                service.rotate(kept.refreshToken()).orElseThrow();
        clock.advance(Duration.ofMinutes(15));
        assertTrue(service.rotate(renewed.refreshToken()).isPresent(), "the client's chain carries on");
        assertTrue(service.rotate(lost.refreshToken()).isEmpty(), "the lost answer's credential was retired");
    }

    @Test
    void purgeDeletesRevokedAndExpiredFamiliesWithTheirCredentials() {
        MutableClock clock = new MutableClock();
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, event -> {});
        RefreshSessionService.Issued kept = service.create(CUSTOMER);
        RefreshSessionService.Issued loggedOut = service.create(CUSTOMER);
        service.revokeSession(loggedOut.id());

        assertEquals(1, service.purgeInactive());
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM refresh_sessions", Integer.class));
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM refresh_credentials", Integer.class));

        clock.advance(Duration.ofSeconds(3601));
        assertEquals(1, service.purgeInactive());
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM refresh_credentials", Integer.class));
        assertTrue(service.validate(tokenOf(kept)).hasErrors(), "a purged family authenticates nothing");
    }

    @Test
    void theSessionCheckRejectsTokensWithoutFreshSessionState() {
        MutableClock clock = new MutableClock();
        RefreshSessionService real =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, event -> {});
        RefreshSessionService.Issued login = real.create(CUSTOMER);

        AtomicBoolean down = new AtomicBoolean(true);
        var delegate = org.mockito.AdditionalAnswers.delegatesTo(jdbc);
        JdbcTemplate database = mock(JdbcTemplate.class, invocation -> {
            if (down.get()) {
                throw new DataAccessResourceFailureException("database down");
            }
            return delegate.answer(invocation);
        });
        RefreshSessionService verifier =
                new RefreshSessionService(database, new RefreshProperties(3600, 3600, 30), clock, event -> {});

        assertTrue(verifier.validate(tokenOf(login)).hasErrors(), "no cached state during an outage");
        down.set(false);
        assertFalse(verifier.validate(tokenOf(login)).hasErrors());
        down.set(true);
        jdbc.update("UPDATE refresh_sessions SET revoked = TRUE WHERE id = ?", login.id());
        clock.advance(RefreshSessionService.CACHE_TTL.minusMillis(1));
        assertFalse(verifier.validate(tokenOf(login)).hasErrors(), "the session cache is still fresh");
        clock.advance(Duration.ofMillis(1));
        assertTrue(verifier.validate(tokenOf(login)).hasErrors(), "the outage does not extend the cache lifetime");
        down.set(false);
        assertTrue(verifier.validate(tokenOf(login)).hasErrors(), "recovery reads the revocation");
        assertEquals(Optional.empty(), real.rotate(login.refreshToken()));
    }

    /** The check reads the live row, the logout overtakes it, and only then is the state cached. */
    @Test
    void aSessionCheckOvertakenByItsRevocationIsNotCached() {
        java.util.concurrent.atomic.AtomicReference<Runnable> afterRead =
                new java.util.concurrent.atomic.AtomicReference<>(() -> {});
        var delegate = org.mockito.AdditionalAnswers.delegatesTo(jdbc);
        JdbcTemplate database = mock(JdbcTemplate.class, invocation -> {
            Object result = delegate.answer(invocation);
            if (invocation.getArguments().length > 0
                    && String.valueOf((Object) invocation.getArgument(0)).startsWith("SELECT revoked")) {
                afterRead.getAndSet(() -> {}).run();
            }
            return result;
        });
        RefreshSessionService service = new RefreshSessionService(
                database, new RefreshProperties(3600, 3600, 30), new MutableClock(), event -> {});
        RefreshSessionService.Issued login = service.create(CUSTOMER);
        afterRead.set(() -> service.revokeSession(login.id()));

        service.validate(tokenOf(login));

        assertTrue(service.validate(tokenOf(login)).hasErrors());
    }

    @Test
    void reuseAndLogoutAnnounceTheRevokedSession() {
        MutableClock clock = new MutableClock();
        List<Object> published = new java.util.ArrayList<>();
        RefreshSessionService service =
                new RefreshSessionService(jdbc, new RefreshProperties(3600, 3600, 30), clock, published::add);
        RefreshSessionService.Issued stolen = service.create(CUSTOMER);
        service.rotate(stolen.refreshToken()).orElseThrow();
        assertEquals(List.of(), published);

        clock.advance(Duration.ofSeconds(31));
        assertEquals(Optional.empty(), service.rotate(stolen.refreshToken()));
        assertEquals(List.of(new SessionRevokedEvent(stolen.id())), published);

        RefreshSessionService.Issued loggedOut = service.create(CUSTOMER);
        service.revoke(loggedOut.refreshToken());
        assertEquals(new SessionRevokedEvent(loggedOut.id()), published.getLast());
    }

    @BeforeEach
    void setUp() {
        jdbc.update("DELETE FROM refresh_credentials");
        jdbc.update("DELETE FROM refresh_sessions");
        userRepository.deleteAll();
        userRepository.save(new AppUser(
                "customer@taskflow.com", passwordEncoder.encode("Pass1234"), "Customer", "555-0101", "ROLE_CUSTOMER"));
    }

    @Test
    void mobileRefreshRotatesOneTimeCredentialAndReuseRevokesTheEntireSessionFamily() throws Exception {
        String loginJson = mockMvc.perform(post("/api/v1/auth/mobile/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("username", "customer@taskflow.com", "password", "Pass1234"))))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        JsonNode initial = objectMapper.readTree(loginJson);
        String firstAccess = initial.get("accessToken").asText();
        String firstRefresh = initial.get("refreshToken").asText();
        assertNotNull(firstRefresh);

        // Rotate once: returns a new access token and a new refresh token.
        String rotatedJson = mockMvc.perform(post("/api/v1/auth/mobile/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("refreshToken", firstRefresh))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("customer@taskflow.com"))
                .andReturn()
                .getResponse()
                .getContentAsString();
        JsonNode rotated = objectMapper.readTree(rotatedJson);
        String secondAccess = rotated.get("accessToken").asText();
        String secondRefresh = rotated.get("refreshToken").asText();
        assertNotEquals(firstRefresh, secondRefresh);

        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", "Bearer " + secondAccess))
                .andExpect(status().isOk());

        // Replaying the already-used first refresh token is detected as theft/reuse and revokes the family!
        mockMvc.perform(post("/api/v1/auth/mobile/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("refreshToken", firstRefresh))))
                .andExpect(status().isUnauthorized());

        // Both the second refresh token AND the active access token of that family are now dead.
        mockMvc.perform(post("/api/v1/auth/mobile/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("refreshToken", secondRefresh))))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", "Bearer " + secondAccess))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", "Bearer " + firstAccess))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void webCookieRefreshRequiresCsrfAndRotatesCookies() throws Exception {
        var loginRes = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("username", "customer@taskflow.com", "password", "Pass1234"))))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse();
        Cookie refreshCookie = loginRes.getCookie("refresh_token");
        assertNotNull(refreshCookie);
        // The SPA cannot read the credential; the hint tells it (and nginx) that it can renew.
        Cookie hint = loginRes.getCookie("taskflow_session");
        assertNotNull(hint);
        assertFalse(hint.isHttpOnly());
        assertEquals("1", hint.getValue());

        // Without CSRF token, browser refresh is forbidden (403).
        mockMvc.perform(post("/api/v1/auth/refresh").cookie(refreshCookie)).andExpect(status().isForbidden());

        // Obtain the real double-submit XSRF-TOKEN cookie + header (never .with(csrf()), which
        // replaces the shared CsrfFilter's CookieCsrfTokenRepository in the cached Spring context).
        var csrfRes = mockMvc.perform(get("/api/v1/auth/csrf"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse();
        Cookie xsrfCookie = csrfRes.getCookie("XSRF-TOKEN");
        String xsrfHeader =
                objectMapper.readTree(csrfRes.getContentAsString()).get("token").asText();

        // With CSRF token, browser refresh rotates both cookies.
        var refreshRes = mockMvc.perform(post("/api/v1/auth/refresh")
                        .cookie(refreshCookie, xsrfCookie)
                        .header("X-XSRF-TOKEN", xsrfHeader))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("customer@taskflow.com"))
                .andReturn()
                .getResponse();
        Cookie newAccess = refreshRes.getCookie("access_token");
        Cookie newRefresh = refreshRes.getCookie("refresh_token");
        assertNotNull(newAccess);
        assertNotNull(newRefresh);
        assertNotEquals(refreshCookie.getValue(), newRefresh.getValue());
        assertNotNull(refreshRes.getCookie("taskflow_session"));

        // Replaying the used cookie (grace 0 here) is reuse: 401, and the 401 drops the cookies so
        // the SPA stops trying to renew a dead session.
        var rejected = mockMvc.perform(post("/api/v1/auth/refresh")
                        .cookie(refreshCookie, xsrfCookie)
                        .header("X-XSRF-TOKEN", xsrfHeader))
                .andExpect(status().isUnauthorized())
                .andReturn()
                .getResponse();
        assertTrue(rejected.getHeaders("Set-Cookie").stream()
                .anyMatch(value -> value.startsWith("taskflow_session=;") && value.contains("Max-Age=0")));
        assertTrue(rejected.getHeaders("Set-Cookie").stream()
                .anyMatch(value -> value.startsWith("refresh_token=;") && value.contains("Max-Age=0")));
    }
}
