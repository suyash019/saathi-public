// Physical therapy: prescribed home exercises, plan details and PT visits, from documented records only.
// No progress tracking and no patient-facing mode.
import { plain, plainAll } from "../db/connection.js";
import { citationsFor, withCitations } from "../lib/citations.js";
import { normalizeText, notFound, parseJson } from "../lib/util.js";

const LIVE = "record_status IN ('active','needs_review','conflict')";

export function frequencyLabel(e) {
  const parts = [];
  const n = (v, word) => `${v} ${word}${v === 1 ? "" : "s"}`;
  if (e.sets && e.reps) parts.push(`${n(e.sets, "set")} of ${n(e.reps, "rep")}`);
  else if (e.sets) parts.push(n(e.sets, "set"));
  else if (e.reps) parts.push(n(e.reps, "rep"));
  if (e.hold_seconds) parts.push(`hold ${e.hold_seconds} seconds`);
  if (e.duration_minutes) parts.push(`${e.duration_minutes} minutes`);
  if (e.times_per_day) parts.push(e.times_per_day === 1 ? "once a day" : e.times_per_day === 2 ? "twice a day" : `${e.times_per_day} times a day`);
  if (e.days_per_week) parts.push(e.days_per_week === 7 ? "every day" : `${e.days_per_week} days a week`);
  return parts.length ? parts.join(", ") : "Frequency not documented";
}

function planShape(db, p) {
  if (!p) return null;
  return {
    id: p.id,
    therapist: p.therapist,
    organization: p.organization,
    visit_frequency: p.visit_frequency,
    start_date: p.start_date,
    end_date: p.end_date,
    precautions: parseJson(p.precautions_json, []),
    goals: parseJson(p.goals_json, []),
    record_status: p.record_status,
    citations: citationsFor(db, "pt_plans", p.id),
  };
}

function exerciseDiscrepancies(db, patientId, e) {
  return plainAll(
    db
      .prepare(
        "SELECT id, field, description, severity FROM discrepancies WHERE patient_id = ? AND status = 'open' AND entity_type IN ('pt_exercise','pt_exercises') AND (entity_id = ? OR lower(entity_key) = ?)",
      )
      .all(patientId, e.id, normalizeText(e.name)),
  );
}

export function exerciseShape(db, patientId, e, plans = new Map()) {
  const sessionsPerWeek = e.times_per_day && e.days_per_week ? e.times_per_day * e.days_per_week : null;
  return {
    id: e.id,
    name: e.name,
    description: e.description,
    instructions: e.instructions,
    sets: e.sets,
    reps: e.reps,
    hold_seconds: e.hold_seconds,
    duration_minutes: e.duration_minutes,
    times_per_day: e.times_per_day,
    days_per_week: e.days_per_week,
    sessions_per_week: sessionsPerWeek,
    frequency_label: frequencyLabel(e),
    assistance: e.assistance,
    equipment: e.equipment,
    precautions: e.precautions,
    plan_id: e.plan_id,
    plan: e.plan_id ? (plans.get(e.plan_id) ?? null) : null,
    record_status: e.record_status,
    origin: e.origin,
    citations: citationsFor(db, "pt_exercises", e.id),
    discrepancies: exerciseDiscrepancies(db, patientId, e),
  };
}

export function listPlans(db, patientId) {
  return plainAll(db.prepare(`SELECT * FROM pt_plans WHERE patient_id = ? AND ${LIVE} ORDER BY COALESCE(start_date, created_at) DESC`).all(patientId)).map((p) => planShape(db, p));
}

export function listExercises(db, patientId) {
  const plans = new Map(listPlans(db, patientId).map((p) => [p.id, p]));
  const rows = plainAll(db.prepare(`SELECT * FROM pt_exercises WHERE patient_id = ? AND ${LIVE} ORDER BY created_at, name`).all(patientId));
  return rows.map((e) => exerciseShape(db, patientId, e, plans));
}

export function getExercise(db, patientId, exerciseId) {
  const e = plain(db.prepare("SELECT * FROM pt_exercises WHERE id = ? AND patient_id = ?").get(exerciseId, patientId));
  if (!e) throw notFound("Exercise not found for this patient");
  return e;
}

/** Upcoming PT visits from appointments (kind or title mentions physical therapy). */
export function ptVisits(db, patientId, { fromDate }) {
  const rows = plainAll(
    db
      .prepare(
        `SELECT * FROM appointments WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict')
         AND (lower(COALESCE(kind,'')) LIKE '%therap%' OR lower(COALESCE(kind,'')) IN ('pt','physical_therapy','home_health_pt')
              OR lower(title) LIKE '%physical therap%' OR lower(title) LIKE '%physiotherap%' OR title LIKE '%PT %' OR title LIKE 'PT%' OR lower(title) LIKE '%home exercise%')
         AND (starts_at IS NULL OR substr(starts_at, 1, 10) >= ?)
         ORDER BY COALESCE(starts_at, '9999') LIMIT 20`,
      )
      .all(patientId, fromDate),
  );
  return withCitations(db, "appointments", rows);
}

/** PT-related providers (therapists, home health agencies). */
export function ptProviders(db, patientId) {
  const rows = plainAll(
    db
      .prepare(
        `SELECT * FROM providers WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict')
         AND (lower(COALESCE(role,'')) LIKE '%therap%' OR lower(COALESCE(role,'')) LIKE '%physio%' OR lower(COALESCE(organization,'')) LIKE '%rehab%')`,
      )
      .all(patientId),
  );
  return withCitations(db, "providers", rows);
}

export function generalPrecautions(db, patientId) {
  return withCitations(
    db,
    "safety_precautions",
    plainAll(db.prepare("SELECT * FROM safety_precautions WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict') ORDER BY created_at").all(patientId)),
  );
}
