-- F2 family schedule-change notifications: per-member opt-in, web push subscriptions, detected
-- schedule changes (batched per child) and per-recipient channel deliveries.

-- A member's own choice for one child. No row = defaults by relationship/role (parents on).
CREATE TABLE family_notification_prefs (
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  schedule_changes INTEGER NOT NULL DEFAULT 0 CHECK (schedule_changes IN (0,1)),
  channels_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(channels_json)),   -- e.g. ["sms","push"]
  updated_at TEXT NOT NULL,
  PRIMARY KEY (caregiver_id, patient_id)
);

-- Web push subscriptions (one per browser/device). Removed when the push service answers 404/410.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  last_success_at TEXT,
  failed_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_subscriptions_caregiver ON push_subscriptions(caregiver_id);

-- One detected schedule change (from an audit_log tool record or recordScheduleChange()).
-- Events of one child within a 2-minute window are sent together as one batch.
CREATE TABLE schedule_change_events (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  actor_caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('audit','direct')),
  audit_id TEXT UNIQUE,
  action TEXT NOT NULL,
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),   -- [{ text, task_id, medication }]
  occurred_at TEXT NOT NULL,
  batch_id TEXT,
  processed_at TEXT
);
CREATE INDEX idx_sce_pending ON schedule_change_events(patient_id, processed_at, occurred_at);

-- One channel delivery (sms | push) of one batch to one member. Deferred during quiet hours.
CREATE TABLE family_notification_deliveries (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  notification_id TEXT REFERENCES notifications(id) ON DELETE SET NULL,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('sms','push')),
  status TEXT NOT NULL CHECK (status IN ('pending','deferred','sent','mocked','failed','skipped')),
  reason TEXT,
  body TEXT NOT NULL,
  title TEXT,
  path TEXT NOT NULL,                 -- relative link, e.g. /children/<id>?tab=schedule&highlight=<task>
  meta_json TEXT CHECK (meta_json IS NULL OR json_valid(meta_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (batch_id, caregiver_id, channel)
);
CREATE INDEX idx_fnd_caregiver ON family_notification_deliveries(caregiver_id, channel, status, updated_at);
