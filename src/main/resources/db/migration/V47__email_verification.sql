-- Email verification for customer accounts (https://github.com/stefanf81/taskflow-enterprise/issues/215).
--
-- A customer account sees and changes bookings by its e-mail address, so the address must be proven
-- before it does: registration e-mails a 6-digit code, and the customer appointment endpoints answer
-- 403 until the code is entered (ADR-025).
--
-- app_users.email_verified_at
--     When the address was proven; NULL = not yet. Existing customer accounts start unverified: any of
--     them could be an address someone registered without owning it. Admin accounts are verified.
-- app_users.verification_code_hash / _expires_at / _attempts / _sent_at
--     The current code: SHA-256 hex of the 6 digits (never the code itself), its expiry (15 minutes),
--     the wrong guesses against it (5 at most) and when it was e-mailed (resend throttle). Cleared once
--     the address is verified.
-- app_users.verification_window_started_at / verification_codes_in_window
--     How many codes were e-mailed to the address in the current 24 hours (5 at most): bounds both the
--     guesses per day and the mail someone can cause to an address that is not theirs.
--
-- Valid on H2 and PostgreSQL.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS verification_code_hash VARCHAR(64);
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS verification_code_expires_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS verification_attempts INTEGER DEFAULT 0 NOT NULL;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS verification_code_sent_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS verification_window_started_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS verification_codes_in_window INTEGER DEFAULT 0 NOT NULL;

UPDATE app_users SET email_verified_at = CURRENT_TIMESTAMP WHERE role = 'ROLE_ADMIN' AND email_verified_at IS NULL;
