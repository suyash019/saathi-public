-- Identity hints from extractors that know a fact's stable id (fixture replay: the manifest fact_id).
-- Lets the same item under different names in different documents merge into one record.
CREATE TABLE fact_identity (
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  fact_key TEXT NOT NULL,
  fact_table TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (patient_id, fact_table, fact_key)
);
