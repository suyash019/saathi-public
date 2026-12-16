-- Instant family schedule-change alerts: per-type private preferences, per-recipient follow-up windows,
-- and delivery claims/retries.

-- Which change types a member wants (["moved","added",...]). NULL = defaults by role (parents: everything
-- except "completed"; others: nothing until they opt in). Only ever read for the signed-in member.
ALTER TABLE family_notification_prefs ADD COLUMN types_json TEXT CHECK (types_json IS NULL OR json_valid(types_json));

-- Who an event was dispatched to. 'sent' = part of an immediate notification; 'held' = arrived inside the
-- recipient's 60-second window and waits for the one follow-up at window_ends_at.
CREATE TABLE family_change_recipients (
  event_id TEXT NOT NULL REFERENCES schedule_change_events(id) ON DELETE CASCADE,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('held','sent')),
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),   -- this recipient's (type-filtered) changes
  window_ends_at TEXT,
  batch_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, caregiver_id)
);
CREATE INDEX idx_fcr_held ON family_change_recipients(status, window_ends_at);

-- The open grouping window per (recipient, child): changes before window_ends_at are held.
CREATE TABLE family_notify_windows (
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  window_ends_at TEXT NOT NULL,
  PRIMARY KEY (caregiver_id, patient_id)
);

-- Deliveries: 'sending' claims a row before the network call (never sent twice), attempts and
-- next_attempt_at drive retries with backoff. SQLite cannot alter a CHECK: rebuild (nothing references it).
CREATE TABLE family_notification_deliveries_new (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  notification_id TEXT REFERENCES notifications(id) ON DELETE SET NULL,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('sms','push','email')),
  status TEXT NOT NULL CHECK (status IN ('pending','deferred','sending','sent','mocked','failed','skipped')),
  reason TEXT,
  body TEXT NOT NULL,
  title TEXT,
  path TEXT NOT NULL,
  meta_json TEXT CHECK (meta_json IS NULL OR json_valid(meta_json)),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (batch_id, caregiver_id, channel)
);
INSERT INTO family_notification_deliveries_new(id, batch_id, notification_id, caregiver_id, patient_id, channel, status, reason, body, title, path, meta_json, created_at, updated_at)
  SELECT id, batch_id, notification_id, caregiver_id, patient_id, channel, status, reason, body, title, path, meta_json, created_at, updated_at
  FROM family_notification_deliveries;
DROP TABLE family_notification_deliveries;
ALTER TABLE family_notification_deliveries_new RENAME TO family_notification_deliveries;
CREATE INDEX idx_fnd_caregiver ON family_notification_deliveries(caregiver_id, channel, status, updated_at);
CREATE INDEX idx_fnd_due ON family_notification_deliveries(status, next_attempt_at);
