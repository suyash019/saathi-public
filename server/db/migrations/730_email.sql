-- Email channel for family schedule-change alerts.

-- Every email attempt (live Gmail or mock). Mirrors sms_outbox so members can see what was sent.
CREATE TABLE email_outbox (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  to_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT,
  provider TEXT NOT NULL CHECK (provider IN ('mock','gmail_smtp','gmail_oauth2','custom')),
  status TEXT NOT NULL CHECK (status IN ('sent','mocked','failed','skipped')),
  provider_message_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_email_outbox_caregiver ON email_outbox(caregiver_id, created_at);

-- Allow channel 'email' in family_notification_deliveries (SQLite cannot alter a CHECK: rebuild).
-- Nothing references this table, so it can be dropped and recreated inside the migration transaction.
CREATE TABLE family_notification_deliveries_new (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  notification_id TEXT REFERENCES notifications(id) ON DELETE SET NULL,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('sms','push','email')),
  status TEXT NOT NULL CHECK (status IN ('pending','deferred','sent','mocked','failed','skipped')),
  reason TEXT,
  body TEXT NOT NULL,
  title TEXT,
  path TEXT NOT NULL,
  meta_json TEXT CHECK (meta_json IS NULL OR json_valid(meta_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (batch_id, caregiver_id, channel)
);
INSERT INTO family_notification_deliveries_new
  SELECT id, batch_id, notification_id, caregiver_id, patient_id, channel, status, reason, body, title, path, meta_json, created_at, updated_at
  FROM family_notification_deliveries;
DROP TABLE family_notification_deliveries;
ALTER TABLE family_notification_deliveries_new RENAME TO family_notification_deliveries;
CREATE INDEX idx_fnd_caregiver ON family_notification_deliveries(caregiver_id, channel, status, updated_at);
