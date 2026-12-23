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
   use it up (the counter is committed even though the request fails, and the row lock serialises parallel guesses). A
   new code, with fresh attempts, at most once a minute **and 5 times in 24 hours per address** (429 otherwise),
   registrations included. That leaves an attacker 25 guesses a day against 10^6 codes (0.0025% a day), and is also all
   the mail registration can cause to an address that is not theirs (guest bookings have their own limit: at most 5
   cancel/move mails per address in 24 hours, without the typed name, `NotificationOutboxWriter`). Every failure (wrong, expired, used up, no code)
   gives one answer, so nothing is revealed.
4. **The state is checked per request, not carried in the token.** `AccountTokenCheck` already reads every token's
   account (cached 10 s per JVM) and now also reads `email_verified_at`. So existing tokens keep working and no new token
   has to be issued. Only "verified" is answered from that cache: "not verified" is always read again, because a cached
   one can be older than the code just entered (read before its commit, or by another replica), so verifying applies at
   once everywhere. Unlike token validation, this check **fails closed**: an unknown account, or an unreadable one with
   nothing cached, is not verified, because it guards customer data.
5. **Existing customer accounts must verify too.** Any of them could be an address someone registered without owning
   it. V47 marks existing admins verified and leaves every customer unverified; an account from before this change asks
   for its first code with *resend*.
6. **The code travels through the notification outbox**, written in the transaction that stores its hash
   (`EmailVerificationCodeIssuedEvent` → `VerificationCodeNotifier`), so a code is sent if and only if it was saved. A
   new account and its first code are one transaction (`EmailVerificationService.register`). With two, a second
   registration of the address could take the account over in between, and saving the code then restored the first
   registration's password. So if the code cannot be stored, no account is created and registration answers with the
   error. Only a database failure does that; during one, a new address can be told from an existing one.
7. **Clients learn the state from the session**: `emailVerified` on the login, refresh and `/auth/me` responses (web)
   and the mobile login and refresh responses. The web portal shows the code form instead of the booking list until
   it is true and does not request the list before then.

8. **An unverified account passes to whoever registers its address now.** Nobody has proven that address, so a new
   registration replaces the password and details, raises the token version (which ends every session of the earlier
   registration) and e-mails a code within the limits of decision 3. Without this, whoever registered an address first kept
   its real owner out for good, since there is no password reset. Verified and admin accounts are never touched; their
   owner gets the existing notice. Two races are closed: a login whose password was checked before the switch opens no
   session (`AccountUserDetails` carries the token version it was checked against), and a token from before it cannot
   verify the account (`verify` compares versions under the row lock).
9. **Mail delivery is required in production.** Without it nobody could verify, so the prod profile refuses to start with
   the simulated gateway (`app.notification.require-delivery`). Disposable stacks opt out with
   `APP_REQUIRE_NOTIFICATION_DELIVERY=false`; their codes are in the admin's Notifications tab.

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
- **A production deployment needs SMTP before it takes this version** (decision 9), or it does not start.
- Until an address is verified, someone else can register it again, which signs its owner out and replaces the password,
  or use up its 5 codes for the day. They gain no access; the owner registers again (the next day, if the codes are used
  up). Entering a code once ends this for good.
- **Accepted risk: whether an address has a verified account can be found out.** Registration answers the same either
  way, but signing in with the password just registered works for a new or unverified address (decision 8) and fails for a
  verified one. The attempt is not silent: the owner of a verified account gets the existing notice, and any other
  address gets a code. Closing this means opening no session until the address is verified, which puts the code between
  every new customer and their first sign-in and changes the mobile login. What leaks is that someone is a customer, not
  their bookings. Revisit if registrations for addresses that are not the sender's show up in volume.
- Every existing customer has to enter a code once. They are told on the web portal, which offers to send one.
- The code is in the outbox row (plain text, like every outgoing message) until the retention job deletes it. Someone
  who can read that table can read every booking anyway.
- The admin can still read customer bookings; that is the admin's role, not an ownership question.
