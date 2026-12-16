-- Automatic "missed" handling: a task still 'scheduled' after its block ended (+ grace) is marked missed
-- with status_reason 'not checked off' (medicine: 'no status recorded'; no medication_events row).
-- auto_missed_for = the start_at that was auto-marked, so each task occurrence is auto-marked at most once
-- (even if it is later checked off, unchecked, or moved back).
ALTER TABLE tasks ADD COLUMN auto_missed_for TEXT;
CREATE INDEX idx_tasks_auto_missed ON tasks(patient_id, status, start_at);
