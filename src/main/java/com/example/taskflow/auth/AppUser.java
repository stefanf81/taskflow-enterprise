package com.example.taskflow.auth;

import com.example.taskflow.core.EntityTimestampListener;
import com.example.taskflow.core.Timestamped;
import jakarta.persistence.*;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import org.jspecify.annotations.Nullable;

@Entity
@Table(name = "app_users")
@EntityListeners(EntityTimestampListener.class)
public class AppUser implements Timestamped {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, unique = true)
    private String email;

    @Column(name = "password_hash", nullable = false)
    private String passwordHash;

    @Column(name = "full_name", nullable = false, length = 100)
    private String fullName;

    @Column(length = 50)
    private String phone;

    @Column(nullable = false, length = 50)
    private String role; // "ROLE_ADMIN", "ROLE_CUSTOMER"

    /** Copied into every access token; raising it revokes all of them (V39, {@link AccountTokenCheck}). */
    @Column(name = "token_version", nullable = false)
    private int tokenVersion;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    /** When the address was proven with an e-mailed code; {@code null} = not yet (V47, ADR-025). */
    @Column(name = "email_verified_at")
    private Instant emailVerifiedAt;

    /** SHA-256 hex of the current 6-digit code, never the code itself; {@code null} once verified. */
    @Column(name = "verification_code_hash", length = 64)
    private String verificationCodeHash;

    @Column(name = "verification_code_expires_at")
    private Instant verificationCodeExpiresAt;

    @Column(name = "verification_recovery_hash", length = 64)
    private @Nullable String verificationRecoveryHash;

    /** Wrong guesses against the current code. */
    @Column(name = "verification_attempts", nullable = false)
    private int verificationAttempts;

    @Column(name = "verification_code_sent_at")
    private Instant verificationCodeSentAt;

    /** Start of the 24 hours {@link #verificationCodesInWindow} counts. */
    @Column(name = "verification_window_started_at")
    private Instant verificationWindowStartedAt;

    /** Codes e-mailed in the current window; survives a re-registration, so it cannot be reset by one. */
    @Column(name = "verification_codes_in_window", nullable = false)
    private int verificationCodesInWindow;

    @Override
    public void markCreated(LocalDateTime now) {
        createdAt = now;
    }

    public AppUser() {}

    public AppUser(String email, String passwordHash, String fullName, String phone, String role) {
        this.email = email;
        this.passwordHash = passwordHash;
        this.fullName = fullName;
        this.phone = phone;
        this.role = role;
    }

    public String getEmail() {
        return email;
    }

    public String getPasswordHash() {
        return passwordHash;
    }

    public void setPasswordHash(String passwordHash) {
        this.passwordHash = passwordHash;
    }

    public String getRole() {
        return role;
    }

    public int getTokenVersion() {
        return tokenVersion;
    }

    public boolean isEmailVerified() {
        return emailVerifiedAt != null;
    }

    public Instant getEmailVerifiedAt() {
        return emailVerifiedAt;
    }

    /** Marks the address proven and forgets the code. */
    public void markEmailVerified(Instant now) {
        emailVerifiedAt = now;
        verificationCodeHash = null;
        verificationCodeExpiresAt = null;
        verificationRecoveryHash = null;
        verificationAttempts = 0;
    }

    /**
     * Hands a never-verified account to whoever registers the address now: new password and contact
     * details, and a raised token version, which ends every session of the previous registration.
     */
    void reregister(String newPasswordHash, String newFullName, String newPhone) {
        passwordHash = newPasswordHash;
        fullName = newFullName;
        phone = newPhone;
        tokenVersion++;
    }

    /** How many codes were e-mailed in the window that contains {@code now}. */
    int verificationCodesSentWithin(Duration window, Instant now) {
        return verificationWindowStartedAt != null && now.isBefore(verificationWindowStartedAt.plus(window))
                ? verificationCodesInWindow
                : 0;
    }

    /** Replaces the current code (a new code gets a fresh set of attempts) and counts it. */
    void issueVerificationCode(String codeHash, Instant expiresAt, Instant sentAt, Duration window) {
        int sent = verificationCodesSentWithin(window, sentAt);
        if (sent == 0) {
            verificationWindowStartedAt = sentAt;
        }
        verificationCodesInWindow = sent + 1;
        verificationCodeHash = codeHash;
        verificationCodeExpiresAt = expiresAt;
        verificationCodeSentAt = sentAt;
        verificationAttempts = 0;
    }

    void recordWrongVerificationCode() {
        verificationAttempts++;
    }

    @Nullable String getVerificationRecoveryHash() {
        return verificationRecoveryHash;
    }

    void setVerificationRecoveryHash(String hash) {
        verificationRecoveryHash = hash;
    }

    String getVerificationCodeHash() {
        return verificationCodeHash;
    }

    Instant getVerificationCodeExpiresAt() {
        return verificationCodeExpiresAt;
    }

    int getVerificationAttempts() {
        return verificationAttempts;
    }

    Instant getVerificationCodeSentAt() {
        return verificationCodeSentAt;
    }
}
