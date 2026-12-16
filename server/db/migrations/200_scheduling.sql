-- Scheduling (workstream B). Extends care_requirements and tasks from 001_core.sql and adds
-- weekly schedule snapshots. See docs/scheduling-architecture.md.

-- ---------------------------------------------------------------- care_requirements
-- Requirements derived from structured records (origin = 'system') carry a stable derivation key
-- so deriveCareRequirements() can upsert them idempotently:
--   meal:<slot> | meal:snack:<preference id> | medsched:<medication_schedules id> | med:<id>:prn |
--   med:<id>:untimed | ex:<pt_exercises id> | appt:<appointments id> | break:<caregiver_availability id>
ALTER TABLE care_requirements ADD COLUMN derivation_key TEXT;
ALTER TABLE care_requirements ADD COLUMN source_table TEXT;     -- structured record the requirement came from
ALTER TABLE care_requirements ADD COLUMN source_id TEXT;
ALTER TABLE care_requirements ADD COLUMN caregiver_id TEXT;     -- set for caregiver-specific requirements (breaks)
-- [{"kind":"anchor","requirement_id":"..","anchor":"breakfast","mode":"offset|within|before|after","offset_minutes":-30,"tolerance_minutes":5,"basis":".."}]
ALTER TABLE care_requirements ADD COLUMN dependencies_json TEXT CHECK (dependencies_json IS NULL OR json_valid(dependencies_json));
-- documented     clock time / anchor / window comes from a document
-- preference     time comes from the patient's routine preferences
-- derived        spread by a documented rule (e.g. exercises N times/day across the duty day)
-- default        system default (e.g. meal time with no documented routine); caregiver should adjust
-- not_documented no timing documented: NO tasks are generated, a warning is shown instead
-- as_needed      PRN / as needed: never scheduled
ALTER TABLE care_requirements ADD COLUMN timing_status TEXT NOT NULL DEFAULT 'documented'
  CHECK (timing_status IN ('documented','preference','derived','default','not_documented','as_needed'));
ALTER TABLE care_requirements ADD COLUMN blocked_reason TEXT;   -- tasks are generated with status 'blocked'
ALTER TABLE care_requirements ADD COLUMN warnings_json TEXT CHECK (warnings_json IS NULL OR json_valid(warnings_json));
ALTER TABLE care_requirements ADD COLUMN classification_note TEXT;
CREATE UNIQUE INDEX idx_req_derivation ON care_requirements(patient_id, derivation_key) WHERE derivation_key IS NOT NULL;

-- ---------------------------------------------------------------- tasks
ALTER TABLE tasks ADD COLUMN constraint_basis TEXT;
ALTER TABLE tasks ADD COLUMN duration_source TEXT CHECK (duration_source IS NULL OR duration_source IN ('documented','estimated','caregiver'));
ALTER TABLE tasks ADD COLUMN fixed_start TEXT;                -- documented start of a hard task (validation reference)
ALTER TABLE tasks ADD COLUMN warnings_json TEXT CHECK (warnings_json IS NULL OR json_valid(warnings_json));
ALTER TABLE tasks ADD COLUMN notes TEXT;                      -- caregiver notes
ALTER TABLE tasks ADD COLUMN edited_at TEXT;                  -- caregiver changed time/duration/title: generator never moves it
ALTER TABLE tasks ADD COLUMN edited_by TEXT;
ALTER TABLE tasks ADD COLUMN carried_from_task_id TEXT;
ALTER TABLE tasks ADD COLUMN missed_at TEXT;
ALTER TABLE tasks ADD COLUMN actual_end TEXT;                 -- reported actual end (overruns); input for duration learning
CREATE INDEX idx_tasks_requirement ON tasks(requirement_id);

-- ---------------------------------------------------------------- weekly snapshots
-- One row per (patient, caregiver, ISO week starting Monday); replaced on regeneration.
-- Keeps the planned schedule so plans can later be compared with what actually happened.
CREATE TABLE schedule_snapshots (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  week_start TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  task_count INTEGER NOT NULL,
  tasks_json TEXT NOT NULL CHECK (json_valid(tasks_json)),
  conflicts_json TEXT CHECK (conflicts_json IS NULL OR json_valid(conflicts_json)),
  stats_json TEXT CHECK (stats_json IS NULL OR json_valid(stats_json)),
  UNIQUE (patient_id, caregiver_id, week_start)
);
