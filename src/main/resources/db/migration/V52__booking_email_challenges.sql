CREATE TABLE booking_email_challenges (
    email_hash VARCHAR(64) PRIMARY KEY,
    code_hash VARCHAR(64) NOT NULL,
    expires_at_ms BIGINT NOT NULL
);

CREATE INDEX idx_booking_email_challenges_expiry ON booking_email_challenges (expires_at_ms);
