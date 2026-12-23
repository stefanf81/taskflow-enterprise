package com.example.taskflow.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.example.taskflow.auth.internal.UserRepository;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Import;
import org.springframework.context.event.EventListener;

/** Account and verification code are one transaction: nobody sees the account before its code exists. */
@SpringBootTest(properties = {"app.rate-limit.enabled=false", "app.schedulers.enabled=false"})
@Import(RegistrationTransactionIntegrationTest.WhileIssuing.class)
class RegistrationTransactionIntegrationTest {

    private static final String EMAIL = "one-transaction@example.com";

    /** Runs a test's action while the code is being issued, inside the registration's transaction. */
    @TestConfiguration
    static class WhileIssuing {
        final AtomicReference<Runnable> action = new AtomicReference<>(() -> {});

        @EventListener
        void onIssued(EmailVerificationCodeIssuedEvent event) {
            action.get().run();
        }
    }

    @Autowired
    private EmailVerificationService verification;

    @Autowired
    private UserRepository users;

    @Autowired
    private WhileIssuing whileIssuing;

    @AfterEach
    void cleanUp() {
        whileIssuing.action.set(() -> {});
        users.findByEmailIgnoreCase(EMAIL).ifPresent(users::delete);
    }

    private static AppUser account() {
        return new AppUser(EMAIL, "hash", "Jane", null, "ROLE_CUSTOMER");
    }

    @Test
    void noAccountIsLeftWhenItsCodeCannotBeQueued() {
        whileIssuing.action.set(() -> {
            throw new IllegalStateException("outbox down");
        });

        assertThrows(IllegalStateException.class, () -> verification.register(account()));

        assertTrue(users.findByEmailIgnoreCase(EMAIL).isEmpty());
    }

    /** Otherwise it could take the account over, and saving the code would put this password back. */
    @Test
    void anotherRequestCannotSeeTheAccountBeforeItsCodeIsStored() {
        AtomicReference<Boolean> visible = new AtomicReference<>();
        whileIssuing.action.set(() -> visible.set(CompletableFuture.supplyAsync(
                        () -> users.findByEmailIgnoreCase(EMAIL).isPresent())
                .orTimeout(10, TimeUnit.SECONDS)
                .join()));

        verification.register(account());

        assertEquals(false, visible.get());
        assertTrue(users.findByEmailIgnoreCase(EMAIL).orElseThrow().getVerificationCodeHash() != null);
    }
}
