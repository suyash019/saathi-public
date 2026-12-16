// Small synthetic-record builders for platform tests (all data fictional).
import { randomUUID } from "node:crypto";

const ts = () => new Date().toISOString();

export function insertTask(db, { patientId, category = "other", title = "Task", start_at, duration = 15, constraint = "hard", status = "scheduled", linked_table = null, linked_id = null, caregiverId = null, instructions = null, description = null }) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO tasks(id, patient_id, caregiver_id, category, title, description, start_at, duration_minutes, constraint_type, status, linked_table, linked_id, instructions, origin, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'manual', ?, ?)`,
  ).run(id, patientId, caregiverId, category, title, description, start_at, duration, constraint, status, linked_table, linked_id, instructions, ts(), ts());
  return id;
}

export function insertMedication(db, patientId, { name = "Metformin", strength = "500 mg", dose = "1 tablet", food_instructions = null, quantity_on_hand = null, units_per_dose = null, record_status = "active", sig = null, refills_remaining = null } = {}) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO medications(id, patient_id, name, strength, dose, sig, food_instructions, quantity_on_hand, units_per_dose, refills_remaining, record_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, patientId, name, strength, dose, sig, food_instructions, quantity_on_hand, units_per_dose, refills_remaining, record_status, ts(), ts());
  return id;
}

export function insertMedSchedule(db, patientId, medicationId, time_of_day) {
  db.prepare("INSERT INTO medication_schedules(id, medication_id, patient_id, time_of_day, documented, created_at) VALUES (?,?,?,?,1,?)").run(randomUUID(), medicationId, patientId, time_of_day, ts());
}

export function insertAppointment(db, patientId, { title = "Cardiology follow-up", starts_at, provider_name = "Dr. Imani Rao", location = "Riverside Clinic" }) {
  const id = randomUUID();
  db.prepare("INSERT INTO appointments(id, patient_id, title, provider_name, location, starts_at, duration_minutes, created_at, updated_at) VALUES (?,?,?,?,?,?,60,?,?)").run(
    id,
    patientId,
    title,
    provider_name,
    location,
    starts_at,
    ts(),
    ts(),
  );
  return id;
}

export function insertDiscrepancy(db, patientId, { description = "Metformin dose differs between the discharge summary (500 mg) and the pharmacy label (1000 mg).", severity = "safety_critical" } = {}) {
  const id = randomUUID();
  db.prepare("INSERT INTO discrepancies(id, patient_id, entity_type, entity_key, field, description, severity, values_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(
    id,
    patientId,
    "medication",
    "metformin",
    "dose",
    description,
    severity,
    "[]",
    ts(),
  );
  return id;
}

/** A Date for a wall-clock time in America/New_York (December: UTC-5). */
export const nyTime = (local) => new Date(`${local}:00-05:00`);

/** Words that would amount to advising what to do after a missed dose. */
export const MISSED_DOSE_ADVICE = /\b(take|give|administer)\b[^.]*\b(now|late|missed|extra|double)\b|\bdouble (up|the dose)\b|\bskip the next\b/i;
