ALTER TABLE conversations ADD COLUMN scope_key TEXT NOT NULL DEFAULT '';
CREATE INDEX conversation_by_scope ON conversations(caregiver_id,patient_id,scope_key,updated_at);
