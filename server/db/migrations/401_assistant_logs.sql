-- Assistant & caregiver logs (workstream D1).
-- Generated doctor/family reports are stored as immutable snapshots so a printed report can be
-- reopened exactly as it was produced. The HTML is rendered deterministically from records and
-- caregiver logs (no model-written content).
CREATE TABLE patient_reports (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  audience TEXT NOT NULL CHECK (audience IN ('doctor','family')),
  period_start TEXT NOT NULL,           -- 'YYYY-MM-DD' local
  period_end TEXT NOT NULL,             -- 'YYYY-MM-DD' local (inclusive)
  html TEXT NOT NULL,
  summary_json TEXT CHECK (summary_json IS NULL OR json_valid(summary_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_patient_reports_patient ON patient_reports(patient_id, created_at);

CREATE INDEX idx_log_extractions_log ON log_extractions(log_id);
CREATE INDEX idx_incidents_patient ON incident_reports(patient_id, occurred_at);
CREATE INDEX idx_caregiver_memory_cg ON caregiver_memory(caregiver_id);
