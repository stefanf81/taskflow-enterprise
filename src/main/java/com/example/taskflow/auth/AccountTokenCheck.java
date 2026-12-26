package com.example.taskflow.auth;

import com.example.taskflow.auth.internal.UserRepository;
import com.example.taskflow.core.LogSanitizer;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataAccessException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionException;

/**
 * Ties every access token to the current state of its account
 * (https://github.com/stefanf81/taskflow-enterprise/issues/218).
 *
 * <p>A token is rejected when its account no longer exists, when the account's role is not one of
 * the token's authorities (demoted), or when its {@value #VERSION_CLAIM} claim is not the account's
 * current {@code token_version}. {@link #revokeAllTokens} raises that version, which revokes every
 * token of the account at once without knowing their ids. Tokens issued before V39 have no claim and
 * count as version 0, the column's default.
 *
 * <p>The account state is cached per JVM for {@link #CACHE_TTL}, so the check costs one indexed query
 * per account and interval rather than one per request. A change made through
 * {@link #revokeAllTokens} applies at once on this replica; a change made elsewhere (another replica,
 * or straight in the database) applies within that interval.
 *
 * <p>If there is no fresh cached state and the database cannot be read, authentication fails: an
 * outage never extends the cache lifetime for {@link #validate}. {@link #emailVerified} does fall
 * back to an older state then, but only behind an accepted token.
 */
@Component
public class AccountTokenCheck {

    private static final Logger logger = LoggerFactory.getLogger(AccountTokenCheck.class);

    /** The access-token claim carrying the account's token version. */
    static final String VERSION_CLAIM = "tv";

    static final Duration CACHE_TTL = Duration.ofSeconds(10);
    static final int MAX_CACHED = 10_000;
    private static final Duration WARN_INTERVAL = Duration.ofSeconds(30);

    /** What a token is checked against; {@code emailVerified} gates the customer endpoints (ADR-025). */
    record AccountState(int tokenVersion, String role, boolean emailVerified) {}

    /** {@code state} empty: no such account. */
    private record Cached(Optional<AccountState> state, Instant loadedAt) {}

    private final UserRepository users;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final ConcurrentHashMap<String, Cached> cache = new ConcurrentHashMap<>();
    /** Counts changes made here, so a read that one overtook does not leave the old state in the cache. */
    private final AtomicLong changes = new AtomicLong();

    private final AtomicReference<Instant> lastWarning = new AtomicReference<>(Instant.EPOCH);

    @Autowired
    AccountTokenCheck(UserRepository users, ApplicationEventPublisher events) {
        this(users, events, TokenProvider.TOKEN_CLOCK);
    }

    AccountTokenCheck(UserRepository users, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Whether the account may use the customer appointment endpoints: its address is verified, or it
     * is an admin (verified by role). An unknown account, or an unreadable one with nothing cached,
     * is not: unlike token validation this fails closed, since it guards customer data (ADR-025).
     *
     * <p>Only "verified" is taken from the cache. It never becomes untrue, while a cached "not
     * verified" can be older than the code the customer has just entered (read before that commit, or
     * by another replica) and would refuse them for up to {@link #CACHE_TTL}. So that answer is always
     * read again; clients do not call the gated endpoints before verifying, so this costs little.
     */
    public boolean emailVerified(String username) {
        if (username == null || username.isBlank()) {
            return false;
        }
        Optional<AccountState> state;
        try {
            state = current(username);
            if (!verified(state)) {
                state = load(username);
            }
        } catch (DataAccessException | TransactionException e) {
            Cached stale = cache.get(key(username));
            if (stale == null) {
                warnRateLimited(e);
                return false;
            }
            state = stale.state();
        }
        return verified(state);
    }

    private static boolean verified(Optional<AccountState> state) {
        return state.map(s -> s.emailVerified() || "ROLE_ADMIN".equals(s.role()))
                .orElse(false);
    }

    /** Validator of the JWT decoder; see the class comment. */
    OAuth2TokenValidatorResult validate(Jwt jwt) {
        String username = jwt.getSubject();
        if (username == null || username.isBlank()) {
            return failure("The token names no account.");
        }
        Optional<AccountState> state;
        try {
            state = current(username);
        } catch (DataAccessException | TransactionException e) {
            warnRateLimited(e);
            return failure("The account could not be verified.");
        }
        if (state.isEmpty()) {
            return failure("The account no longer exists.");
        }
        if (versionOf(jwt) != state.get().tokenVersion()) {
            return failure("The token has been revoked.");
        }
        if (!hasAuthority(jwt, state.get().role())) {
            return failure("The account's role has changed.");
        }
        return OAuth2TokenValidatorResult.success();
    }

    /**
     * Revokes every access token of the account: raises its token version (committed by this call
     * unless the caller's transaction is active), forgets the cached state and publishes
     * {@link AccountTokensRevokedEvent}. Unknown accounts are ignored.
     */
    void revokeAllTokens(String username) {
        if (users.incrementTokenVersion(username) == 0) {
            return;
        }
        forget(username);
        events.publishEvent(new AccountTokensRevokedEvent(username));
    }

    /** Drops the cached state, so the next check reads the account again (a change made in the database). */
    void forget(String username) {
        changes.incrementAndGet();
        cache.remove(key(username));
    }

    private Optional<AccountState> current(String username) {
        String key = key(username);
        Instant now = Instant.now(clock);
        Cached cached = cache.get(key);
        if (cached != null && now.isBefore(cached.loadedAt().plus(CACHE_TTL))) {
            return cached.state();
        }
        return load(username);
    }

    /** Reads the account and caches the answer. */
    private Optional<AccountState> load(String username) {
        String key = key(username);
        Instant now = Instant.now(clock);
        long changesBefore = changes.get();
        Optional<AccountState> state = users.findTokenState(username)
                .map(row -> new AccountState(row.getTokenVersion(), row.getRole(), row.getEmailVerifiedAt() != null));
        if (cache.size() >= MAX_CACHED) {
            cache.values().removeIf(entry -> !now.isBefore(entry.loadedAt().plus(CACHE_TTL)));
            if (cache.size() >= MAX_CACHED) {
                cache.clear();
            }
        }
        cache.put(key, new Cached(state, now));
        // Checked after the put: a change from here on removes the entry itself.
        if (changes.get() != changesBefore) {
            cache.remove(key);
        }
        return state;
    }

    /** The account version a token was issued for (0 without the claim). */
    static int versionOf(Jwt jwt) {
        Object claim = jwt.getClaims().get(VERSION_CLAIM);
        return claim instanceof Number number ? number.intValue() : 0;
    }

    private static boolean hasAuthority(Jwt jwt, String role) {
        String scope = jwt.getClaimAsString("scope");
        return role != null && scope != null && Arrays.asList(scope.split(" ")).contains(role);
    }

    private static String key(String username) {
        return username.trim().toLowerCase(Locale.ROOT);
    }

    private static OAuth2TokenValidatorResult failure(String description) {
        return OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token", description, null));
    }

    private void warnRateLimited(RuntimeException e) {
        Instant now = Instant.now(clock);
        Instant last = lastWarning.get();
        if (now.isAfter(last.plus(WARN_INTERVAL)) && lastWarning.compareAndSet(last, now)) {
            logger.warn("Account token rejected, the account could not be read: {}", LogSanitizer.safeMessage(e));
        }
    }
}
