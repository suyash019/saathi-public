// Read helpers over the core schema (001_core.sql) used by the no-model fallback and reports
// when another workstream's tool is not available. Read-only; every fact row carries citations.
// Callers must have checked patient access already.
import { plainAll } from "../db/connection.js";
import { withCitations } from "../lib/citations.js";
import { addDays, addMinutesLocal, parseJson } from "../lib/util.js";

const LIVE = "record_status IN ('active','needs_review','conflict')";

export function activeMedications(db, patientId, today = null) {
  const meds = withCitations(
    db,
    "medications",
    plainAll(
      db
        .prepare(
          `SELECT * FROM medications WHERE patient_id = ? AND ${LIVE} AND discontinued_date IS NULL
           AND (end_date IS NULL OR ? IS NULL OR end_date >= ?) ORDER BY name`,
        )
        .all(patientId, today, today),
    ),
  );
  for (const m of meds) {
    m.schedules = plainAll(db.prepare("SELECT * FROM medication_schedules WHERE medication_id = ? ORDER BY time_of_day").all(m.id)).map((s) => ({
      ...s,
      days_of_week: parseJson(s.days_of_week_json, null),
    }));
  }
  return meds;
}

export function exercises(db, patientId) {
  return withCitations(db, "pt_exercises", plainAll(db.prepare(`SELECT * FROM pt_exercises WHERE patient_id = ? AND ${LIVE} ORDER BY name`).all(patientId)));
}

export function ptPlans(db, patientId) {
  return withCitations(db, "pt_plans", plainAll(db.prepare(`SELECT * FROM pt_plans WHERE patient_id = ? AND ${LIVE}`).all(patientId))).map((p) => ({
    ...p,
    precautions: parseJson(p.precautions_json, null),
    goals: parseJson(p.goals_json, null),
  }));
}

export function appointmentsBetween(db, patientId, fromLocal, toLocal) {
  return withCitations(
    db,
    "appointments",
    plainAll(
      db
        .prepare(`SELECT * FROM appointments WHERE patient_id = ? AND ${LIVE} AND starts_at >= ? AND starts_at < ? ORDER BY starts_at`)
        .all(patientId, fromLocal, toLocal),
    ),
  );
}

export function tasksBetween(db, patientId, fromLocal, toLocal, { includeCancelled = false } = {}) {
  return plainAll(
    db
      .prepare(
        `SELECT * FROM tasks WHERE patient_id = ? AND start_at >= ? AND start_at < ? ${includeCancelled ? "" : "AND status NOT IN ('cancelled')"} ORDER BY start_at`,
      )
      .all(patientId, fromLocal, toLocal),
  );
}

// The calendar includes carryovers. Keep start-only semantics for reports and task creation.
export function taskEnd(t) {
  const end = addMinutesLocal(t.start_at, t.duration_minutes);
  return t.actual_end && t.actual_end > end ? t.actual_end : end;
}

export function tasksOnDay(db, patientId, day) {
  const midnight = day + "T00:00";
  return tasksBetween(db, patientId, addDays(day, -1) + "T00:00", addDays(day, 1) + "T00:00")
    .filter(t => t.start_at >= midnight || taskEnd(t) > midnight);
}

export function allergies(db, patientId) {
  return withCitations(db, "allergies", plainAll(db.prepare(`SELECT * FROM allergies WHERE patient_id = ? AND ${LIVE} ORDER BY substance`).all(patientId)));
}

export function dietaryRestrictions(db, patientId) {
  return withCitations(db, "dietary_restrictions", plainAll(db.prepare(`SELECT * FROM dietary_restrictions WHERE patient_id = ? AND ${LIVE}`).all(patientId)));
}

export function preferences(db, patientId, category = null) {
  return withCitations(
    db,
    "preferences",
    plainAll(
      db
        .prepare(`SELECT * FROM preferences WHERE patient_id = ? AND ${LIVE} ${category ? "AND category = ?" : ""} ORDER BY category, item`)
        .all(...(category ? [patientId, category] : [patientId])),
    ),
  );
}

export function conditions(db, patientId) {
  return withCitations(db, "conditions", plainAll(db.prepare(`SELECT * FROM conditions WHERE patient_id = ? AND ${LIVE} ORDER BY name`).all(patientId)));
}

export function openDiscrepancies(db, patientId) {
  return plainAll(db.prepare("SELECT * FROM discrepancies WHERE patient_id = ? AND status = 'open' ORDER BY created_at").all(patientId)).map((d) => ({
    ...d,
    values: parseJson(d.values_json, []),
  }));
}

/** Human-readable dose line, verbatim where documented. */
export function medicationLine(m) {
  const head = [m.name, m.strength].filter(Boolean).join(" ");
  const how = m.sig || [m.dose, m.route, m.frequency_text].filter(Boolean).join(", ");
  return `${head}${how ? ` — ${how}` : ""}`;
}

/** Medication rows (with schedules and citations) for the given ids, in the given order. */
export function medicationsByIds(db, patientId, ids) {
  const out = [];
  for (const id of ids) {
    const row = db.prepare("SELECT * FROM medications WHERE id = ? AND patient_id = ?").get(id, patientId);
    if (!row) continue;
    const [m] = withCitations(db, "medications", [{ ...row }]);
    m.schedules = plainAll(db.prepare("SELECT * FROM medication_schedules WHERE medication_id = ? ORDER BY time_of_day").all(m.id)).map((s) => ({ ...s, days_of_week: parseJson(s.days_of_week_json, null) }));
    out.push(m);
  }
  return out;
}

/** Exercise rows (with citations) for the given ids, in the given order. */
export function exercisesByIds(db, patientId, ids) {
  const out = [];
  for (const id of ids) {
    const row = db.prepare("SELECT * FROM pt_exercises WHERE id = ? AND patient_id = ?").get(id, patientId);
    if (row) out.push(withCitations(db, "pt_exercises", [{ ...row }])[0]);
  }
  return out;
}
