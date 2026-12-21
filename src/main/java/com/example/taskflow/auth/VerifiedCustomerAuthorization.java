package com.example.taskflow.auth;

import java.util.function.Supplier;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.authorization.AuthorizationManager;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.web.access.intercept.RequestAuthorizationContext;

/**
 * The customer appointment endpoints (issue #215, ADR-025): a customer or admin whose address is
 * verified. Those endpoints find bookings by the account's address, so an account registered with
 * someone else's address must not reach them until it has proven the address with the e-mailed code.
 * The state comes from {@link AccountTokenCheck} (cached briefly per account, dropped on verification)
 * and fails closed. An anonymous request is denied before the check, so it still gets 401.
 */
final class VerifiedCustomerAuthorization implements AuthorizationManager<RequestAuthorizationContext> {

    private final AccountTokenCheck accounts;

    VerifiedCustomerAuthorization(AccountTokenCheck accounts) {
        this.accounts = accounts;
    }

    @Override
    public AuthorizationDecision authorize(
            Supplier<? extends Authentication> authentication, RequestAuthorizationContext context) {
        Authentication current = authentication.get();
        if (current == null || !current.isAuthenticated()) {
            return new AuthorizationDecision(false);
        }
        boolean customerOrAdmin = current.getAuthorities().stream()
                .map(GrantedAuthority::getAuthority)
                .anyMatch(a -> "ROLE_CUSTOMER".equals(a) || "ROLE_ADMIN".equals(a));
        return new AuthorizationDecision(customerOrAdmin && accounts.emailVerified(current.getName()));
    }
}
