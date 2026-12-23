package com.example.taskflow.auth.internal;

import com.example.taskflow.auth.AppUser;
import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
public interface UserRepository extends JpaRepository<AppUser, Long> {

    /**
     * Case-insensitive lookup written as {@code lower(col) = lower(:email)} so PostgreSQL
     * can use the functional index from V28 (the derived {@code IgnoreCase} form generates
     * {@code upper(col) = upper(?)}, which a plain B-tree index cannot serve).
     */
    @Query("SELECT u FROM AppUser u WHERE lower(u.email) = lower(:email)")
    Optional<AppUser> findByEmailIgnoreCase(@Param("email") String email);

    @Query("SELECT u.id FROM AppUser u WHERE u.role = 'ROLE_ADMIN' AND lower(u.email) <> lower(:email) ORDER BY u.id")
    List<Long> findOtherAdminIds(@Param("email") String email);

    /** The account, row-locked: serialises verification-code guesses and resends (ADR-025). */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT u FROM AppUser u WHERE lower(u.email) = lower(:email)")
    Optional<AppUser> findByEmailForUpdate(@Param("email") String email);

    /**
     * What an access token is checked against: the account's token version and role, and whether its
     * address is verified (the customer appointment endpoints require it, ADR-025).
     */
    @Query("SELECT u.tokenVersion AS tokenVersion, u.role AS role, u.emailVerifiedAt AS emailVerifiedAt "
            + "FROM AppUser u WHERE lower(u.email) = lower(:email)")
    Optional<TokenState> findTokenState(@Param("email") String email);

    /** Revokes every token of the account; returns the number of accounts changed (0 or 1). */
    @Transactional
    @Modifying
    @Query("UPDATE AppUser u SET u.tokenVersion = u.tokenVersion + 1 WHERE lower(u.email) = lower(:email)")
    int incrementTokenVersion(@Param("email") String email);

    interface TokenState {
        int getTokenVersion();

        String getRole();

        java.time.Instant getEmailVerifiedAt();
    }
}
