-- Care modules (medication, physical therapy, nutrition). Owned by workstream C.

-- Cache for external lookups that never carry patient data (YouTube tutorial searches by
-- exercise name, USDA FoodData Central lookups by food name). Saves API quota.
CREATE TABLE care_external_cache (
  provider TEXT NOT NULL,               -- 'youtube' | 'usda_fdc'
  query_key TEXT NOT NULL,              -- normalized query text (generic, no patient identifiers)
  results_json TEXT NOT NULL CHECK (json_valid(results_json)),
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (provider, query_key)
);

-- Curated synthetic recipe library rows are shared (patient_id NULL) and keyed for idempotent seeding.
ALTER TABLE recipes ADD COLUMN library_key TEXT;
ALTER TABLE recipes ADD COLUMN tags_json TEXT CHECK (tags_json IS NULL OR json_valid(tags_json));
CREATE UNIQUE INDEX idx_recipes_library_key ON recipes(library_key) WHERE library_key IS NOT NULL;

-- Medication events: who recorded it (caregiver UI or an agent acting on an explicit caregiver
-- instruction) and any documented-limit warnings shown at the time (PRN).
ALTER TABLE medication_events ADD COLUMN actor TEXT;
ALTER TABLE medication_events ADD COLUMN warnings_json TEXT CHECK (warnings_json IS NULL OR json_valid(warnings_json));

CREATE INDEX idx_care_medevents_med ON medication_events(medication_id, scheduled_for);
CREATE INDEX idx_care_inventory_med ON medication_inventory_counts(medication_id, counted_at);
CREATE INDEX idx_care_meal_plans_patient ON meal_plans(patient_id, week_start);
CREATE INDEX idx_care_mpi_patient_date ON meal_plan_items(patient_id, date);
CREATE INDEX idx_care_meal_checks_patient ON meal_checks(patient_id, created_at);
CREATE INDEX idx_care_grocery_lists_patient ON grocery_lists(patient_id, created_at);
CREATE INDEX idx_care_grocery_items_list ON grocery_items(list_id);
CREATE INDEX idx_care_exercises_plan ON pt_exercises(plan_id);
