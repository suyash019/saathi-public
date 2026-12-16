-- Family handover: dated notes for a specific day (from school, from the family's update the evening
-- before). Unlike preferences they describe that day only ("tired after swimming", "loose tooth") and are
-- shown on the shift for their date. Every row is cited through fact_sources('handover_notes', id).
CREATE TABLE handover_notes (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  note_date TEXT,                         -- YYYY-MM-DD the note is about
  from_who TEXT,                          -- e.g. "school (Ms. Whitfield)", "Mom"
  item TEXT NOT NULL,
  details TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_handover_notes_patient_date ON handover_notes(patient_id, note_date);
