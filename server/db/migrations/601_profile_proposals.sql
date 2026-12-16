-- Learn: what a helper notices during a handover becomes a *proposed* profile update. Nothing changes in
-- the child's approved profile until a parent approves it ("never silently overwrite"). A parent's own
-- log entries still apply directly, because the parent owns the profile.
CREATE TABLE profile_proposals (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_log_id TEXT REFERENCES caregiver_logs(id) ON DELETE SET NULL,
  proposed_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('preference','routine_time')),
  item_json TEXT NOT NULL CHECK (json_valid(item_json)),   -- the extracted item, as it would be applied
  summary TEXT NOT NULL,                                     -- one line for the parent
  quote TEXT,                                                -- the helper's own words
  citation_id TEXT REFERENCES source_citations(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_profile_proposals_patient ON profile_proposals(patient_id, status, created_at);
