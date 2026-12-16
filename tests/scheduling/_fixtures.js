// Synthetic, Maya-like structured records for scheduling tests (fictional data only).
import { newId, nowIso, addDays, localNow, dayOfWeek } from "../../server/lib/util.js";

/** Next Monday at least a week from today (so "now" is always before the test horizon). */
export function nextMonday() {
  const today = localNow("America/New_York").date;
  const base = addDays(today, 7);
  const dow = dayOfWeek(base);
  return addDays(base, (8 - dow) % 7);
}

const now = () => nowIso();

export function insertMedication(db, patientId, fields) {
  const id = fields.id ?? newId();
  const row = { name: "Med", record_status: "active", prn: 0, ...fields };
  db.prepare(
    `INSERT INTO medications(id, patient_id, name, strength, dose, sig, start_date, end_date, discontinued_date, prn, prn_indication, food_instructions, record_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, patientId, row.name, row.strength ?? null, row.dose ?? null, row.sig ?? null, row.start_date ?? null, row.end_date ?? null, row.discontinued_date ?? null, row.prn, row.prn_indication ?? null, row.food_instructions ?? null, row.record_status, now(), now());
  for (const s of fields.schedules || []) {
    db.prepare(
      `INSERT INTO medication_schedules(id, medication_id, patient_id, time_of_day, meal_anchor, anchor_offset_minutes, days_of_week_json, start_date, end_date, dose_text, documented, notes, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(newId(), id, patientId, s.time ?? null, s.anchor ?? null, s.offset ?? null, s.days ? JSON.stringify(s.days) : null, s.start_date ?? null, s.end_date ?? null, s.dose_text ?? null, s.documented ?? 1, s.notes ?? null, now());
  }
  return id;
}

export function insertAvailability(db, caregiverId, patientId, rows) {
  for (const r of rows)
    db.prepare("INSERT INTO caregiver_availability(id, caregiver_id, patient_id, kind, day_of_week, date, start_time, end_time, source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(
      newId(),
      caregiverId,
      r.patient_id === undefined ? patientId : r.patient_id,
      r.kind,
      r.day_of_week ?? null,
      r.date ?? null,
      r.start,
      r.end,
      r.source ?? "caregiver",
      now(),
    );
}

export function insertPreference(db, patientId, { category = "routine", item, time, details = null }) {
  db.prepare("INSERT INTO preferences(id, patient_id, category, item, details, time_of_day, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(newId(), patientId, category, item, details, time, now(), now());
}

export function insertAppointment(db, patientId, { title, startsAt, duration = 60, prep = null, kind = null, record_status = "active" }) {
  const id = newId();
  db.prepare("INSERT INTO appointments(id, patient_id, title, kind, starts_at, duration_minutes, prep_instructions, record_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(
    id,
    patientId,
    title,
    kind,
    startsAt,
    duration,
    prep,
    record_status,
    now(),
    now(),
  );
  return id;
}

export function insertExercise(db, patientId, fields) {
  const id = newId();
  db.prepare(
    `INSERT INTO pt_exercises(id, patient_id, plan_id, name, sets, reps, hold_seconds, duration_minutes, times_per_day, days_per_week, assistance, instructions, record_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, patientId, fields.plan_id ?? null, fields.name, fields.sets ?? null, fields.reps ?? null, fields.hold_seconds ?? null, fields.duration_minutes ?? null, fields.times_per_day ?? null, fields.days_per_week ?? null, fields.assistance ?? null, fields.instructions ?? null, fields.record_status ?? "active", now(), now());
  return id;
}

export function insertDocRequirement(db, patientId, fields) {
  const id = newId();
  db.prepare(
    `INSERT INTO care_requirements(id, patient_id, category, title, recurrence_json, duration_minutes, duration_source, fixed_time, preferred_window_json, allowed_window_json, constraint_type, constraint_basis, priority, requires_attention, can_reschedule, can_skip, origin, active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?, 'document', 1, ?, ?)`,
  ).run(
    id,
    patientId,
    fields.category,
    fields.title,
    JSON.stringify(fields.recurrence ?? { freq: "daily" }),
    fields.duration ?? null,
    fields.duration ? "documented" : null,
    fields.fixed_time ?? null,
    fields.preferred ? JSON.stringify(fields.preferred) : null,
    fields.allowed ? JSON.stringify(fields.allowed) : null,
    fields.constraint_type,
    fields.basis ?? "From a document",
    fields.priority ?? 3,
    fields.constraint_type === "hard" ? 0 : 1,
    fields.can_skip ?? 1,
    now(),
    now(),
  );
  return id;
}

/**
 * Maya, 78, after a right knee replacement; live-in caregiver. Returns ids for assertions.
 * Horizon week starts at `start` (a Monday).
 */
export function seedMaya(db, { patientId, caregiverId, start }) {
  insertAvailability(db, caregiverId, patientId, [
    { kind: "duty", start: "07:00", end: "21:00", source: "service_agreement" },
    { kind: "break", start: "13:30", end: "14:30", source: "service_agreement" },
    { kind: "sleep", start: "22:00", end: "06:00", source: "service_agreement" },
  ]);
  insertPreference(db, patientId, { item: "Breakfast", time: "07:30", details: "Likes oatmeal and tea" });
  insertPreference(db, patientId, { item: "Lunch", time: "12:00" });
  insertPreference(db, patientId, { item: "Dinner", time: "17:30" });
  insertPreference(db, patientId, { item: "Afternoon snack", time: "15:30" });
  insertPreference(db, patientId, { category: "sleep", item: "Bedtime", time: "21:30" });

  const ids = {};
  ids.metformin = insertMedication(db, patientId, { name: "Metformin", strength: "500 mg", sig: "Take 1 tablet by mouth twice daily with breakfast and dinner", schedules: [{ anchor: "breakfast", offset: 0 }, { anchor: "dinner", offset: 0 }] });
  ids.glipizide = insertMedication(db, patientId, { name: "Glipizide", strength: "5 mg", sig: "Take 1 tablet 30 minutes before breakfast", schedules: [{ anchor: "breakfast", offset: -30 }] });
  ids.lisinopril = insertMedication(db, patientId, { name: "Lisinopril", strength: "10 mg", sig: "Take 1 tablet daily at 8 AM", schedules: [{ time: "08:00" }] });
  ids.aspirin = insertMedication(db, patientId, { name: "Aspirin", strength: "81 mg", sig: "Take 1 tablet daily at 9 AM for 14 days", end_date: addDays(start, 3), schedules: [{ time: "09:00" }] });
  ids.atorvastatin = insertMedication(db, patientId, { name: "Atorvastatin", strength: "20 mg", sig: "Take 1 tablet at bedtime", schedules: [{ anchor: "bedtime", offset: 0 }] });
  ids.acetaminophen = insertMedication(db, patientId, { name: "Acetaminophen", strength: "500 mg", sig: "1-2 tablets every 6 hours as needed for pain", prn: 1, prn_indication: "pain" });
  ids.vitaminD = insertMedication(db, patientId, { name: "Vitamin D3", strength: "1000 IU", sig: "Take 1 tablet daily" });
  ids.gabapentin = insertMedication(db, patientId, { name: "Gabapentin", strength: "100 mg", sig: "Take 1 capsule at 8 PM", record_status: "conflict", schedules: [{ time: "20:00" }] });
  ids.docusate = insertMedication(db, patientId, { name: "Docusate", strength: "100 mg", sig: "Take 1 capsule at 10 AM", record_status: "needs_review", schedules: [{ time: "10:00" }] });

  ids.ankle = insertExercise(db, patientId, { name: "Ankle pumps", sets: 1, reps: 20, times_per_day: 3 });
  ids.heel = insertExercise(db, patientId, { name: "Heel slides", sets: 2, reps: 10, duration_minutes: 10, times_per_day: 2 });

  ids.ptMon = insertAppointment(db, patientId, { title: "Home PT visit", kind: "physical therapy", startsAt: `${start}T10:30` });
  ids.lab = insertAppointment(db, patientId, { title: "Fasting lab draw", kind: "lab", startsAt: `${addDays(start, 1)}T09:00`, duration: 30, prep: "Nothing to eat after midnight. Hold metformin until after the blood draw." });

  ids.laundry = insertDocRequirement(db, patientId, { category: "household", title: "Laundry", recurrence: { freq: "weekly", days: [2, 5] }, duration: 60, constraint_type: "flexible" });
  ids.bath = insertDocRequirement(db, patientId, { category: "personal_care", title: "Sponge bath", preferred: { start: "09:30", end: "09:30" }, duration: 30, constraint_type: "soft" });
  ids.glucose = insertDocRequirement(db, patientId, { category: "monitoring", title: "Blood glucose check", fixed_time: "07:15", duration: 10, constraint_type: "hard", can_skip: 0 });
  ids.groceries = insertDocRequirement(db, patientId, { category: "errand", title: "Grocery shopping", recurrence: { freq: "weekly" }, duration: 60, constraint_type: "flexible" });
  return ids;
}

export const tasksOf = (db, patientId) => db.prepare("SELECT * FROM tasks WHERE patient_id = ? ORDER BY start_at, title").all(patientId).map((r) => ({ ...r }));
