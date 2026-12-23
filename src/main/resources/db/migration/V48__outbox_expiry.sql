-- When a queued mail stops being useful: an appointment reminder that could not be delivered (mail
-- server outage) must not arrive after the appointment. The relay gives such a row up instead of
-- sending it. NULL = never expires (every other mail, and every existing row).
-- Valid on H2 and PostgreSQL.
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE;
