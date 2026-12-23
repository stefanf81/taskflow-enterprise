-- The booking an outbox mail is about: a newer mail replaces the ones still waiting to be sent, so a
-- retried "approved" cannot arrive after "cancelled". NULL for account mail and for older rows.
ALTER TABLE notification_outbox ADD COLUMN appointment_id BIGINT;
CREATE INDEX idx_outbox_appointment ON notification_outbox (appointment_id);

-- Rules only the Java code enforced. No application path writes rows that break them; the clean-up is
-- for rows written by hand.
UPDATE appointments SET reminder_sent = FALSE WHERE reminder_sent IS NULL;
ALTER TABLE appointments ALTER COLUMN reminder_sent SET NOT NULL;

-- A shift that ends before it starts never offered a slot, so removing it changes nothing.
DELETE FROM barber_schedules WHERE day_of_week NOT BETWEEN 1 AND 7 OR start_time >= end_time;
ALTER TABLE barber_schedules ADD CONSTRAINT chk_schedule_day CHECK (day_of_week BETWEEN 1 AND 7);
ALTER TABLE barber_schedules ADD CONSTRAINT chk_schedule_hours CHECK (start_time < end_time);

-- Reversed dates blocked no day; swapping them could block days that hold bookings, so the row goes.
DELETE FROM barber_time_off WHERE end_date < start_date;
ALTER TABLE barber_time_off ADD CONSTRAINT chk_time_off_dates CHECK (start_date <= end_date);

-- RETRYING (V24) was never written by the code, and the relay would never claim such a row.
UPDATE notification_outbox SET status = 'PENDING' WHERE status = 'RETRYING';
ALTER TABLE notification_outbox DROP CONSTRAINT chk_outbox_status;
ALTER TABLE notification_outbox
    ADD CONSTRAINT chk_outbox_status CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED'));
