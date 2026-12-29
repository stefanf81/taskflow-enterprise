ALTER TABLE booking_email_challenges ADD COLUMN send_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE booking_email_challenges ADD COLUMN next_resend_at_ms BIGINT;
