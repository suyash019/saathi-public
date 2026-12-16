-- Core relational schema. Authoritative structured layer.
-- Conventions: ids are TEXT UUIDs; *_at columns are ISO-8601 UTC strings;
-- *_date columns are 'YYYY-MM-DD' in the patient's timezone; times are 'HH:MM' local.
-- JSON columns end in _json and are validated with json_valid().
-- record_status on clinical/patient facts:
--   active        verified against a source (or entered by a person) and in force
--   needs_review  extracted but the citation could not be verified, or ambiguous
--   conflict      contradicted by another source; an open discrepancy exists
--   superseded    replaced by a newer documented record
--   inactive      ended / discontinued
-- FHIR alignment notes are in docs/fhir-mapping.md.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- accounts
CREATE TABLE caregivers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  phone TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                -- sha256 of the opaque session token
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  active_patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_caregiver ON sessions(caregiver_id);

-- FHIR Patient
CREATE TABLE patients (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  preferred_name TEXT,
  dob TEXT,
  sex TEXT,
  pronouns TEXT,
  language TEXT,
  address_json TEXT CHECK (address_json IS NULL OR json_valid(address_json)),
  phone TEXT,
  living_situation TEXT,
  height TEXT,
  weight TEXT,
  mrn TEXT,
  payer TEXT,
  code_status TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  avatar_color TEXT,
  onboarding_status TEXT NOT NULL DEFAULT 'new' CHECK (onboarding_status IN ('new','ingesting','ready')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

-- FHIR CareTeam membership for the caregiver
CREATE TABLE caregiver_patients (
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'primary_caregiver',
  medication_role TEXT NOT NULL DEFAULT 'reminder' CHECK (medication_role IN ('reminder','assist','administer')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (caregiver_id, patient_id)
);
CREATE INDEX idx_cp_patient ON caregiver_patients(patient_id);

-- ---------------------------------------------------------------- documents
-- FHIR DocumentReference
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,           -- relative to DATA_DIR, AES-256-GCM encrypted at rest
  category TEXT,                        -- see server/ingestion/categories.js
  title TEXT,
  document_date TEXT,
  author TEXT,
  summary TEXT,
  page_count INTEGER,
  is_scanned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded','processing','processed','failed')),
  error TEXT,
  extraction_provider TEXT,             -- 'claude' | 'fixture-replay' | 'none'
  processing_log_json TEXT CHECK (processing_log_json IS NULL OR json_valid(processing_log_json)),
  batch_id TEXT,
  uploaded_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  uploaded_at TEXT NOT NULL,
  processed_at TEXT,
  UNIQUE (patient_id, sha256)
);
CREATE INDEX idx_documents_patient ON documents(patient_id);

CREATE TABLE document_pages (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  text_source TEXT NOT NULL CHECK (text_source IN ('pdf_text','ocr_model','ocr_fixture','docx','plain','none')),
  UNIQUE (document_id, page_number)
);
CREATE INDEX idx_pages_patient ON document_pages(patient_id);

CREATE VIRTUAL TABLE document_pages_fts USING fts5(
  text, content='document_pages', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TRIGGER document_pages_ai AFTER INSERT ON document_pages BEGIN
  INSERT INTO document_pages_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER document_pages_ad AFTER DELETE ON document_pages BEGIN
  INSERT INTO document_pages_fts(document_pages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER document_pages_au AFTER UPDATE ON document_pages BEGIN
  INSERT INTO document_pages_fts(document_pages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO document_pages_fts(rowid, text) VALUES (new.rowid, new.text);
END;

-- A verified (or not) pointer into a source document.
CREATE TABLE source_citations (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
  caregiver_log_id TEXT,                -- citation may point to a caregiver log instead of a document
  page_number INTEGER,
  section TEXT,
  quote TEXT NOT NULL,
  char_start INTEGER,
  char_end INTEGER,
  verified INTEGER NOT NULL DEFAULT 0,  -- 1 = quote found on the stated page by deterministic matching
  match_score REAL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_citations_patient ON source_citations(patient_id);
CREATE INDEX idx_citations_document ON source_citations(document_id);

-- Many-to-many: any fact row (table + id) to its citations.
CREATE TABLE fact_sources (
  fact_table TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  citation_id TEXT NOT NULL REFERENCES source_citations(id) ON DELETE CASCADE,
  PRIMARY KEY (fact_table, fact_id, citation_id)
);
CREATE INDEX idx_fact_sources_fact ON fact_sources(fact_table, fact_id);

-- ---------------------------------------------------------------- clinical facts
-- FHIR Condition
CREATE TABLE conditions (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  icd10 TEXT,
  clinical_status TEXT,
  onset_date TEXT,
  notes TEXT,
  origin TEXT NOT NULL DEFAULT 'document' CHECK (origin IN ('document','caregiver_log','manual')),
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_conditions_patient ON conditions(patient_id);

CREATE TABLE medical_history (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  event_date TEXT,
  details TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_history_patient ON medical_history(patient_id);

-- FHIR AllergyIntolerance
CREATE TABLE allergies (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  substance TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('food','medication','environmental','other')),
  reaction TEXT,
  severity TEXT,
  notes TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_allergies_patient ON allergies(patient_id);

-- FHIR NutritionOrder (simplified)
CREATE TABLE dietary_restrictions (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('carbohydrate','sodium','fluid','texture','allergen_avoidance','medication_food','calorie','protein','other')),
  description TEXT NOT NULL,
  limit_value REAL,
  limit_min REAL,
  limit_unit TEXT,
  limit_period TEXT CHECK (limit_period IS NULL OR limit_period IN ('meal','snack','day','week')),
  related_medication_id TEXT REFERENCES medications(id) ON DELETE SET NULL,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_diet_patient ON dietary_restrictions(patient_id);

-- Personal preferences, including food likes/dislikes and routines.
CREATE TABLE preferences (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('food_like','food_dislike','routine','hygiene','social','entertainment','autonomy','communication','comfort','distress','culture','sleep','other')),
  item TEXT NOT NULL,
  details TEXT,
  time_of_day TEXT,                     -- 'HH:MM' when the preference is a time (e.g. breakfast)
  origin TEXT NOT NULL DEFAULT 'document' CHECK (origin IN ('document','caregiver_log','manual')),
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_prefs_patient ON preferences(patient_id);

-- FHIR Practitioner/Organization in the patient's CareTeam
CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT,
  organization TEXT,
  phone TEXT,
  fax TEXT,
  email TEXT,
  address TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_providers_patient ON providers(patient_id);

-- FHIR RelatedPerson
CREATE TABLE emergency_contacts (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  relationship TEXT,
  phone TEXT,
  alt_phone TEXT,
  email TEXT,
  location TEXT,
  is_healthcare_proxy INTEGER NOT NULL DEFAULT 0,
  priority INTEGER,
  notes TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_contacts_patient ON emergency_contacts(patient_id);

-- FHIR MedicationRequest (+ MedicationStatement via medication_events)
CREATE TABLE medications (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  generic_name TEXT,
  brand_name TEXT,
  strength TEXT,
  dose TEXT,
  form TEXT,
  route TEXT,
  frequency_text TEXT,
  sig TEXT,                             -- directions exactly as documented
  purpose TEXT,
  prescriber_name TEXT,
  prescriber_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
  pharmacy_name TEXT,
  start_date TEXT,
  end_date TEXT,                        -- documented planned end of a course
  discontinued_date TEXT,
  discontinued_reason TEXT,
  prn INTEGER NOT NULL DEFAULT 0,
  prn_indication TEXT,
  prn_min_interval_hours REAL,
  prn_max_doses_per_day INTEGER,
  max_daily_dose TEXT,
  food_instructions TEXT,
  special_instructions TEXT,
  quantity_dispensed REAL,
  quantity_on_hand REAL,                -- latest known count (caregiver inventory or dispensed minus recorded doses)
  quantity_unit TEXT,
  units_per_dose REAL,
  days_supply INTEGER,
  refills_remaining INTEGER,
  last_fill_date TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_meds_patient ON medications(patient_id);

-- Documented administration times. Only rows with documented=1 may generate hard tasks.
CREATE TABLE medication_schedules (
  id TEXT PRIMARY KEY,
  medication_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  time_of_day TEXT,                     -- 'HH:MM' if a clock time is documented
  meal_anchor TEXT CHECK (meal_anchor IS NULL OR meal_anchor IN ('breakfast','lunch','dinner','bedtime','snack')),
  anchor_offset_minutes INTEGER,        -- e.g. -30 = 30 minutes before the anchor, as documented
  days_of_week_json TEXT CHECK (days_of_week_json IS NULL OR json_valid(days_of_week_json)), -- null = every day; [0..6] Sunday=0
  start_date TEXT,
  end_date TEXT,
  dose_text TEXT,
  documented INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_medsched_med ON medication_schedules(medication_id);

-- FHIR MedicationAdministration / MedicationStatement events. One row per scheduled dose occurrence.
CREATE TABLE medication_events (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  medication_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  task_id TEXT,
  scheduled_for TEXT NOT NULL,          -- ISO datetime of the scheduled occurrence (or actual time for PRN)
  status TEXT NOT NULL CHECK (status IN ('reminder_given','taken','assisted','administered','refused','missed','unavailable','held')),
  recorded_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL,
  note TEXT,
  units_taken REAL,
  client_op_id TEXT UNIQUE,
  UNIQUE (medication_id, scheduled_for)
);
CREATE INDEX idx_medevents_patient ON medication_events(patient_id);

CREATE TABLE medication_inventory_counts (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  medication_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  count REAL NOT NULL,
  counted_at TEXT NOT NULL,
  counted_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  note TEXT
);

-- ---------------------------------------------------------------- therapy
-- FHIR CarePlan (physical therapy)
CREATE TABLE pt_plans (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  therapist TEXT,
  organization TEXT,
  visit_frequency TEXT,
  start_date TEXT,
  end_date TEXT,
  precautions_json TEXT CHECK (precautions_json IS NULL OR json_valid(precautions_json)),
  goals_json TEXT CHECK (goals_json IS NULL OR json_valid(goals_json)),
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- FHIR ServiceRequest/Activity for an exercise
CREATE TABLE pt_exercises (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  plan_id TEXT REFERENCES pt_plans(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  sets INTEGER,
  reps INTEGER,
  hold_seconds INTEGER,
  duration_minutes INTEGER,
  times_per_day INTEGER,
  days_per_week INTEGER,
  assistance TEXT,
  equipment TEXT,
  precautions TEXT,
  instructions TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_exercises_patient ON pt_exercises(patient_id);

-- FHIR Appointment
CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT,
  provider_name TEXT,
  location TEXT,
  starts_at TEXT,                       -- ISO local datetime 'YYYY-MM-DDTHH:MM' in patient tz
  duration_minutes INTEGER,
  prep_instructions TEXT,
  transport TEXT,
  notes TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_appts_patient ON appointments(patient_id);

-- FHIR Goal
CREATE TABLE care_goals (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  goal TEXT NOT NULL,
  measure TEXT,
  target TEXT,
  review_date TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE safety_precautions (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  precaution TEXT NOT NULL,
  category TEXT,
  details TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- FHIR Observation (assessment items: ADL/IADL levels, fall risk, cognition)
CREATE TABLE functional_status (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  domain TEXT NOT NULL CHECK (domain IN ('adl','iadl','mobility','cognition','sensory','continence','fall_risk','skin','other')),
  item TEXT NOT NULL,
  level TEXT,
  score REAL,
  details TEXT,
  origin TEXT NOT NULL DEFAULT 'document',
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active','needs_review','conflict','superseded','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_func_patient ON functional_status(patient_id);

-- ---------------------------------------------------------------- scheduling
-- Recurring care requirements = task templates (FHIR CarePlan.activity).
CREATE TABLE care_requirements (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  category TEXT NOT NULL,               -- see server/scheduling/categories.js
  title TEXT NOT NULL,
  description TEXT,
  recurrence_json TEXT NOT NULL CHECK (json_valid(recurrence_json)),  -- {"freq":"daily"|"weekly"|"once"|"as_needed","days":[0-6],"times_per_day":n,"date":"YYYY-MM-DD","until":"YYYY-MM-DD"}
  duration_minutes INTEGER,
  duration_source TEXT CHECK (duration_source IS NULL OR duration_source IN ('documented','estimated','caregiver')),
  fixed_time TEXT,                      -- 'HH:MM' when documented as a fixed time
  preferred_window_json TEXT CHECK (preferred_window_json IS NULL OR json_valid(preferred_window_json)), -- {"start":"HH:MM","end":"HH:MM"}
  allowed_window_json TEXT CHECK (allowed_window_json IS NULL OR json_valid(allowed_window_json)),     -- documented hard window, if any
  constraint_type TEXT NOT NULL CHECK (constraint_type IN ('hard','soft','flexible','as_needed')),
  constraint_basis TEXT,                -- why it is hard/soft (e.g. 'documented sig: 08:00 with breakfast')
  priority INTEGER NOT NULL DEFAULT 3,  -- 1 = highest
  requires_attention INTEGER NOT NULL DEFAULT 1,
  can_reschedule INTEGER NOT NULL DEFAULT 1,
  can_skip INTEGER NOT NULL DEFAULT 1,
  instructions TEXT,
  linked_table TEXT,
  linked_id TEXT,
  origin TEXT NOT NULL DEFAULT 'document' CHECK (origin IN ('document','caregiver_log','system','manual','assistant')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_req_patient ON care_requirements(patient_id);

-- Individual scheduled task instances (FHIR Task).
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  requirement_id TEXT REFERENCES care_requirements(id) ON DELETE SET NULL,
  occurrence_key TEXT,                  -- e.g. '2026-12-01#1'; unique per requirement to prevent duplicates
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  start_at TEXT NOT NULL,               -- local 'YYYY-MM-DDTHH:MM' in patient tz
  duration_minutes INTEGER NOT NULL,
  preferred_start TEXT,
  preferred_end TEXT,
  earliest_start TEXT,
  latest_end TEXT,
  constraint_type TEXT NOT NULL CHECK (constraint_type IN ('hard','soft','flexible','as_needed')),
  priority INTEGER NOT NULL DEFAULT 3,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','missed','skipped','cancelled','carried_forward','blocked')),
  status_reason TEXT,
  completed_at TEXT,
  completed_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  can_reschedule INTEGER NOT NULL DEFAULT 1,
  can_skip INTEGER NOT NULL DEFAULT 1,
  requires_attention INTEGER NOT NULL DEFAULT 1,
  dependencies_json TEXT CHECK (dependencies_json IS NULL OR json_valid(dependencies_json)),
  linked_table TEXT,
  linked_id TEXT,
  instructions TEXT,
  origin TEXT NOT NULL DEFAULT 'generated' CHECK (origin IN ('generated','manual','assistant','document','carried_forward')),
  locked INTEGER NOT NULL DEFAULT 0,    -- caregiver pinned it; generator must not move it
  version INTEGER NOT NULL DEFAULT 1,   -- optimistic concurrency for offline sync
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (requirement_id, occurrence_key)
);
CREATE INDEX idx_tasks_patient_start ON tasks(patient_id, start_at);
CREATE INDEX idx_tasks_caregiver_start ON tasks(caregiver_id, start_at);

CREATE TABLE caregiver_availability (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT REFERENCES patients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('duty','break','sleep','off')),
  day_of_week INTEGER,                  -- 0-6 or NULL for a specific date
  date TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  source TEXT,                          -- e.g. 'service_agreement', 'caregiver'
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_avail_caregiver ON caregiver_availability(caregiver_id);

CREATE TABLE schedule_proposals (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL,             -- 'agent:scheduling' | 'system' | 'caregiver'
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected','expired','superseded')),
  operations_json TEXT NOT NULL CHECK (json_valid(operations_json)),
  validation_json TEXT CHECK (validation_json IS NULL OR json_valid(validation_json)),
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX idx_proposals_patient ON schedule_proposals(patient_id);

-- ---------------------------------------------------------------- nutrition
CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  patient_id TEXT REFERENCES patients(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  meal_type TEXT,
  ingredients_json TEXT NOT NULL CHECK (json_valid(ingredients_json)),  -- [{"name","quantity","unit","category"}]
  steps_json TEXT CHECK (steps_json IS NULL OR json_valid(steps_json)),
  prep_minutes INTEGER,
  nutrition_json TEXT CHECK (nutrition_json IS NULL OR json_valid(nutrition_json)), -- estimates with source labels
  source TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE meal_plans (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','archived')),
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE meal_plan_items (
  id TEXT PRIMARY KEY,
  meal_plan_id TEXT NOT NULL REFERENCES meal_plans(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','dinner','snack')),
  recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  notes TEXT,
  check_result_json TEXT CHECK (check_result_json IS NULL OR json_valid(check_result_json)),
  task_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_mpi_plan ON meal_plan_items(meal_plan_id);

CREATE TABLE meal_checks (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at TEXT NOT NULL
);

CREATE TABLE grocery_lists (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  meal_plan_id TEXT REFERENCES meal_plans(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE grocery_items (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES grocery_lists(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  quantity REAL,
  unit TEXT,
  category TEXT,
  checked INTEGER NOT NULL DEFAULT 0,
  source_json TEXT CHECK (source_json IS NULL OR json_valid(source_json)),
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- caregiver records
CREATE TABLE caregiver_logs (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  raw_text TEXT NOT NULL,
  input_mode TEXT NOT NULL DEFAULT 'text' CHECK (input_mode IN ('text','voice')),
  category TEXT,
  structured_json TEXT CHECK (structured_json IS NULL OR json_valid(structured_json)),
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','processed','needs_review','failed')),
  created_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE INDEX idx_logs_patient ON caregiver_logs(patient_id, created_at);

CREATE TABLE log_extractions (
  id TEXT PRIMARY KEY,
  log_id TEXT NOT NULL REFERENCES caregiver_logs(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  target_table TEXT NOT NULL,
  target_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('created','updated','flagged','proposed','none')),
  details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json)),
  created_at TEXT NOT NULL
);

CREATE TABLE incident_reports (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  occurred_at TEXT NOT NULL,
  type TEXT NOT NULL,
  location TEXT,
  description TEXT NOT NULL,
  actions_taken TEXT,
  injuries TEXT,
  notified_json TEXT CHECK (notified_json IS NULL OR json_valid(notified_json)),
  source_log_id TEXT REFERENCES caregiver_logs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE discrepancies (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,            -- 'medication' | 'allergy' | 'dietary_restriction' | 'pt_exercise' | 'appointment' | ...
  entity_key TEXT NOT NULL,             -- normalized identity, e.g. 'metformin'
  entity_id TEXT,
  field TEXT,
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('safety_critical','important','minor')),
  values_json TEXT NOT NULL CHECK (json_valid(values_json)),  -- [{"value": "...", "citation_id": "...", "source": "..."}]
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution_note TEXT,
  resolved_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX idx_discrepancies_patient ON discrepancies(patient_id, status);

-- Changes detected when a later document updates an earlier record.
CREATE TABLE record_changes (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  change_type TEXT NOT NULL CHECK (change_type IN ('added','updated','discontinued','unchanged')),
  basis TEXT NOT NULL CHECK (basis IN ('explicit','inferred')),  -- explicit = the document states the change
  field_changes_json TEXT CHECK (field_changes_json IS NULL OR json_valid(field_changes_json)),
  applied INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- assistant, notifications, integrations
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_conversations_cp ON conversations(caregiver_id, patient_id);

CREATE TABLE conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content_json TEXT NOT NULL CHECK (json_valid(content_json)),  -- full API content blocks
  display_json TEXT CHECK (display_json IS NULL OR json_valid(display_json)),  -- rendered answer, citations, proposals
  created_at TEXT NOT NULL
);
CREATE INDEX idx_cm_conversation ON conversation_messages(conversation_id, created_at);

CREATE TABLE caregiver_memory (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT REFERENCES patients(id) ON DELETE CASCADE,  -- NULL = caregiver-level preference
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (caregiver_id, patient_id, key)
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT REFERENCES patients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','urgent')),
  dedupe_key TEXT NOT NULL UNIQUE,
  related_table TEXT,
  related_id TEXT,
  channels_json TEXT CHECK (channels_json IS NULL OR json_valid(channels_json)),
  sms_status TEXT CHECK (sms_status IS NULL OR sms_status IN ('queued','sent','mocked','failed','skipped')),
  sms_sent_at TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX idx_notifications_caregiver ON notifications(caregiver_id, created_at);

CREATE TABLE notification_preferences (
  caregiver_id TEXT PRIMARY KEY REFERENCES caregivers(id) ON DELETE CASCADE,
  prefs_json TEXT NOT NULL CHECK (json_valid(prefs_json)),
  updated_at TEXT NOT NULL
);

CREATE TABLE sms_outbox (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE CASCADE,
  to_number TEXT NOT NULL,
  body TEXT NOT NULL,
  provider TEXT NOT NULL,               -- 'twilio' | 'mock'
  status TEXT NOT NULL,
  provider_message_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE briefings (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('morning','evening','weekly')),
  for_date TEXT NOT NULL,
  content_md TEXT NOT NULL,
  data_json TEXT CHECK (data_json IS NULL OR json_valid(data_json)),
  generated_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (patient_id, caregiver_id, kind, for_date)
);

CREATE TABLE integration_accounts (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  tokens_encrypted TEXT,
  settings_json TEXT CHECK (settings_json IS NULL OR json_valid(settings_json)),
  status TEXT NOT NULL DEFAULT 'connected',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (caregiver_id, provider)
);

CREATE TABLE calendar_sync_map (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  etag TEXT,
  content_hash TEXT,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (task_id, provider)
);

-- Idempotency ledger for offline-queued and retried client operations.
CREATE TABLE client_operations (
  client_op_id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  patient_id TEXT REFERENCES patients(id) ON DELETE CASCADE,
  op TEXT NOT NULL,
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  applied_at TEXT NOT NULL
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT,
  patient_id TEXT,
  actor TEXT NOT NULL,                  -- 'caregiver' | 'agent:<name>' | 'system' | 'job:<name>'
  action TEXT NOT NULL,
  target_table TEXT,
  target_id TEXT,
  details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_patient ON audit_log(patient_id, created_at);

CREATE TABLE kv_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
