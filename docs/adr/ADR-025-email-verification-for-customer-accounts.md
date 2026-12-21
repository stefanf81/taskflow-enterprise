# ADR-025: Email Verification Before a Customer Account Sees Its Bookings

**Status:** Accepted

## Context

Booking ownership is bound to the customer's e-mail address: a guest books with an address, and a customer account
sees and manages every booking made with its own address (`GET /api/v1/customer/appointments`, and calendar export,
availability, reschedule and cancel under `/api/v1/customer/appointments/*`). Registration did not prove that the
registrant owns the address, and a new account could sign in at once. So anyone could register `victim@example.com`,
read the victim's bookings (name, phone, dates, services) and cancel them (issue #215, P0; TODO §1.1).

`CustomerOwnershipIntegrationTest` documented that behaviour. The secondary oracle the issue also listed (guest cancel
answering differently for an unknown booking and a wrong e-mail) had already been closed: both now get the same 404.

## Decision

1. **A verified address is required for the customer appointment endpoints.** `VerifiedCustomerAuthorization` replaces
   `hasAnyRole("CUSTOMER", "ADMIN")` on all of them: a customer or admin whose address is verified. Admins count as
   verified by role. An unverified account gets 403; an anonymous request still gets 401.
2. **Proof by a 6-digit code**, typed into the client, so the web and the mobile app share one flow and need no deep
   links. Registration issues a code; `POST /api/v1/auth/verify-email {code}` (204) proves the address and
   `POST /api/v1/auth/verify-email/resend` (202) issues a new one. Both need a signed-in account, not a verified one.
3. **The code is hard to guess and never stored.** `SecureRandom`, 10^6 values, stored as SHA-256
   (`app_users.verification_code_hash`, V47) and compared in constant time. It expires after 15 minutes; 5 wrong guesses
   use it up (the counter is committed even though the request fails, and the row lock serialises parallel guesses); a
   new code, with fresh attempts, at most once a minute (429 otherwise). That caps an attacker at 5 guesses a minute
   per account, about 1.4 years on average, before the auth rate limit. Every failure (wrong, expired, used up, no code)
   gives one answer, so nothing is revealed.
4. **The state is checked per request, not carried in the token.** `AccountTokenCheck` already reads every token's
   account (cached 10 s per JVM) and now also reads `email_verified_at`. So existing tokens keep working, verifying
   applies at once on the replica that handled it (`forget`) and within 10 s elsewhere, and no new token has to be
   issued. Unlike token validation, this check **fails closed**: an unknown account, or an unreadable one with nothing
   cached, is not verified, because it guards customer data.
5. **Existing customer accounts must verify too.** Any of them could be an address someone registered without owning
   it. V47 marks existing admins verified and leaves every customer unverified; an account from before this change asks
   for its first code with *resend*.
6. **The code travels through the notification outbox**, written in the transaction that stores its hash
   (`EmailVerificationCodeIssuedEvent` → `VerificationCodeNotifier`), so a code is sent if and only if it was saved. A
   failure to issue the code never turns registration into a 500 (its answer must stay identical for new and existing
   addresses); the customer asks for a new code.
7. **Clients learn the state from the session**: `emailVerified` on the login, refresh and `/auth/me` responses (web)
   and the mobile login and refresh responses. The web portal shows the code form instead of the booking list until
   it is true and does not request the list before then.

Not in this change: the per-booking manage token for guest cancel and review links (issue #215 remediation 1-2). It
replaces the e-mail check in the guest flows and changes them for the mobile app, so it gets its own rollout.

## Consequences

### Positive
- Registering someone else's address no longer exposes or cancels their bookings
  (`CustomerOwnershipIntegrationTest.anAccountThatCannotProveTheAddress_neitherSeesNorCancelsTheGuestsBookings`).
- No token format change, no extra query per request (the account is already read for token validation).

### Negative
- **Breaking for the released mobile app**: it has no code screen, so its customers get 403 on their bookings until the
  mobile app adds one. Verification is per account, so entering the code once on the web unlocks the app too.
- Every existing customer has to enter a code once. They are told on the web portal, which offers to send one.
- The code is in the outbox row (plain text, like every outgoing message) until the retention job deletes it. Someone
  who can read that table can read every booking anyway.
- The admin can still read customer bookings; that is the admin's role, not an ownership question.
