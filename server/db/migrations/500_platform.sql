-- D2 proactive features and platform (notifications, jobs, integrations, offline).
-- Uses the core tables notifications, notification_preferences, sms_outbox, briefings,
-- integration_accounts, calendar_sync_map and client_operations from 001_core.sql.

-- Server-side OAuth 2.0 state (CSRF protection for the consent redirect) and PKCE verifier.
-- The state value itself is never stored, only its SHA-256 hash. Rows expire after 10 minutes.
CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  code_verifier_encrypted TEXT NOT NULL,   -- AES-256-GCM (server/security/auth.js encryptString)
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_oauth_states_caregiver ON oauth_states(caregiver_id);

-- Last run of each background job per scope (e.g. 'global', a caregiver id, a patient id).
-- Used to throttle jobs and to show job health in Settings.
CREATE TABLE job_runs (
  job TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  last_run_at TEXT NOT NULL,
  last_status TEXT NOT NULL CHECK (last_status IN ('ok','error','skipped')),
  details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json)),
  PRIMARY KEY (job, scope_key)
);

CREATE INDEX idx_sms_outbox_caregiver ON sms_outbox(caregiver_id, created_at);
CREATE INDEX idx_briefings_patient ON briefings(patient_id, caregiver_id, for_date);
