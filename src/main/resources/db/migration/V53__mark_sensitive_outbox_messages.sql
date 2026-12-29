-- Older writers omit this column. Hide their message bodies by default during an upgrade.
ALTER TABLE notification_outbox ADD COLUMN sensitive BOOLEAN NOT NULL DEFAULT TRUE;

-- Only historical rows known not to contain an account or booking verification code are public
-- to the admin outbox. New writers set the flag explicitly when enqueueing a verification mail.
UPDATE notification_outbox
SET sensitive = FALSE
WHERE message NOT LIKE 'Subject: Your verification code - %'
  AND message NOT LIKE 'Subject: Your booking code - %';
