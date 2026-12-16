-- Documents workstream (A): ingestion batches, staged extractions, warnings, allergy statements.
-- Range 100-199 is reserved for documents/ingestion/vector.

-- One upload of one or more files. Duplicates are recorded here (they do not create documents).
CREATE TABLE ingestion_batches (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','complete')),
  files_json TEXT NOT NULL CHECK (json_valid(files_json)),     -- [{filename, document_id, status, duplicate_of, error}]
  schedule_json TEXT CHECK (schedule_json IS NULL OR json_valid(schedule_json)), -- hand-off result from scheduling
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_batches_patient ON ingestion_batches(patient_id, created_at);

-- Validated structured extraction for a document, staged between extraction and reconciliation.
CREATE TABLE document_extractions (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,                 -- 'claude' | 'fixture-replay' | 'injected' | 'none'
  extraction_json TEXT CHECK (extraction_json IS NULL OR json_valid(extraction_json)),
  reconciled_at TEXT,
  created_at TEXT NOT NULL
);

-- Warnings about a document the UI should show (e.g. instruction-like text found in it).
CREATE TABLE document_warnings (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                     -- 'prompt_injection' | 'text_unavailable' | 'extraction_unavailable' | 'quote_unverified'
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning')),
  message TEXT NOT NULL,
  details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_doc_warnings_document ON document_warnings(document_id);
CREATE INDEX idx_doc_warnings_patient ON document_warnings(patient_id);

-- Documented statements such as "No known allergies" / "NKDA". Kept separate from allergies so an
-- NKA statement is never mistaken for an allergen, but still cited and compared during reconciliation.
CREATE TABLE allergy_statements (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  statement TEXT NOT NULL CHECK (statement IN ('no_known_allergies','no_known_drug_allergies','no_known_food_allergies')),
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_allergy_statements_patient ON allergy_statements(patient_id);
