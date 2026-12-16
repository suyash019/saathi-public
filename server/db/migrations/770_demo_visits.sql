-- Only synthetic visits created by the public demo. Regular families are never copied.
CREATE TABLE demo_visits (
  patient_id TEXT PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
  mom_id TEXT NOT NULL UNIQUE REFERENCES caregivers(id) ON DELETE CASCADE,
  grandma_id TEXT NOT NULL UNIQUE REFERENCES caregivers(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL
);
