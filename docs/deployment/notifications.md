# Notification delivery

`app.notification.gateway=simulated` is the **offline default** for development, tests and image
AOT training. It marks processed outbox rows SENT without sending email. **Production must select SMTP**
in the separate GitOps repository: customers open their bookings with an emailed code (ADR-025), so an
instance that delivers no mail would lock all of them out. The `prod` profile therefore **refuses to
start** with the simulated gateway. Set the variables below **before** rolling out a version with that
check. Disposable CI/E2E stacks that run `prod` without mail opt out with
`APP_REQUIRE_NOTIFICATION_DELIVERY=false` (`app.notification.require-delivery`) and log a warning.
Verification codes are hidden in the admin's Notifications tab. Playwright's CI and Docker stacks
deliver to a disposable Mailpit inbox instead.

Configure these environment variables using the deployment's secret/config mechanism (never commit
credentials):

```text
APP_NOTIFICATION_GATEWAY=smtp
APP_NOTIFICATION_SMTP_HOST=smtp.example.com
APP_NOTIFICATION_SMTP_PORT=587
APP_NOTIFICATION_SMTP_FROM=bookings@example.com
APP_NOTIFICATION_SMTP_USERNAME=<SMTP account>
APP_NOTIFICATION_SMTP_PASSWORD=<SMTP secret>
```

STARTTLS is enabled and required by default, with certificate hostname verification. For implicit
TLS use port 465 and `APP_NOTIFICATION_SMTP_SSL=true`. Do not disable TLS for a remote server.
Use a verified sender address/domain with the provider's SPF/DKIM/DMARC configuration. These
settings are under `app.notification.smtp.*`, not `spring.mail.*`; the application owns the bounded
`JavaMailSender` configuration. The mail dependency version is managed by Spring Boot.

Connect, read and write timeouts default to 5,000 ms each; the corresponding
`APP_NOTIFICATION_SMTP_CONNECT_TIMEOUT_MS`, `APP_NOTIFICATION_SMTP_READ_TIMEOUT_MS` and
`APP_NOTIFICATION_SMTP_WRITE_TIMEOUT_MS` must each be 1–10,000 ms. Host and sender are required
and validated only in SMTP mode. Context initialization does not connect or send mail. An SMTP
outage is recovered by the outbox, not by failing startup. When the server cannot be reached at all
(connection refused or timed out, credentials rejected), no attempt is counted: the claims return to
PENDING and delivery pauses for 30 s, doubling up to 5 minutes, then resumes on its own. When the
server refuses a login only on a reconnect in the middle of a batch, the messages it already accepted are
SENT and the others count an attempt. Before the pause existed,
every such failure consumed one of a message's 10 attempts, so an outage longer than about three hours
failed every queued message for good (BENCHMARKS §75). A message the server itself rejects still
counts its attempts and stays FAILED after 10.

For local testing, point SMTP at a separately started disposable Mailpit instance on loopback
(port 1025), set a test-only sender address, omit username/password, and set
`APP_NOTIFICATION_SMTP_START_TLS=false`. Use synthetic recipients only. No production/customer
delivery should be used to verify a deployment.

The relay claims at most 50 rows at a time and checks its 20-second budget before every batch and
delivery start. Unstarted claims return to PENDING without consuming a retry. In-flight delivery
is not interrupted at the budget boundary; socket timeouts bound individual transport operations.
Claim validation/snapshot and conditional outcome updates use separate short transactions; SMTP
holds no database transaction/row lock. A session that only fails to close (no answer to QUIT) counts as
delivered. An appointment reminder expires when the appointment starts (`expires_at`): the relay then marks
it FAILED instead of sending it late. Delivery is **at least once**: a crash after SMTP acceptance
or a lost claim may cause duplicates. `X-Taskflow-Notification-Id` provides a stable outbox identifier
for diagnostics, not a guarantee that a provider deduplicates. SENT means transport acceptance,
not proof that the recipient read the message. Logs exclude recipients, content and mail exception
messages. `app.notification.simulate-failures` applies only to the simulated gateway.
