// Medication management: documented schedules, dose status recording, PRN limit checks,
// quantity tracking and refill prediction. Everything here is deterministic. The model never
// decides a dose time, a status transition, a quantity or a refill date.
//
// Times: medication_events.scheduled_for and tasks.start_at are local wall-clock
// 'YYYY-MM-DDTHH:MM' strings in the patient's timezone.
import { plain, plainAll, transaction } from "../db/connection.js";
import { citationsFor, documentUrl } from "../lib/citations.js";
import {
  AppError,
  addDays,
  addMinutesLocal,
  badRequest,
  conflict,
  dayOfWeek,
  diffMinutesLocal,
  fromMinutes,
  localNow,
  newId,
  normalizeText,
  notFound,
  nowIso,
  parseJson,
  toJson,
  toMinutes,
} from "../lib/util.js";

export const MED_STATUSES = ["reminder_given", "taken", "assisted", "administered", "refused", "missed", "unavailable", "held"];
/** Statuses that mean the dose was consumed (and so reduce the remaining quantity). */
export const INTAKE_STATUSES = new Set(["taken", "assisted", "administered"]);
export const PRN_STATUSES = ["taken", "assisted", "administered"];
const PRESCRIPTION_CATEGORIES = new Set(["pharmacy_label", "medication_list", "discharge_summary", "medication_administration_record"]);
/** App default: suggest reordering this many days before the estimated run-out date. */
export const REORDER_LEAD_DAYS = 7;
/** Doses may be recorded at most this far ahead of their scheduled time. */
const MAX_EARLY_MINUTES = 12 * 60;

export const STATUS_LABELS = {
  reminder_given: "Reminder given",
  taken: "Taken",
  assisted: "Taken with assistance",
  administered: "Administered",
  refused: "Refused",
  missed: "Missed",
  unavailable: "Unavailable",
  held: "Held",
};

// A reminder records contact only. The linked task still has an unresolved outcome.
const TASK_EFFECT = {
  reminder_given: { status: "scheduled", reason: "Reminder given; intake not confirmed" },
  taken: { status: "completed", reason: "Medication taken" },
  assisted: { status: "completed", reason: "Medication taken with caregiver assistance" },
  administered: { status: "completed", reason: "Medication administered by caregiver" },
  refused: { status: "skipped", reason: "Dose refused by patient" },
  missed: { status: "missed", reason: "Dose missed" },
  unavailable: { status: "skipped", reason: "Medication unavailable" },
  held: { status: "skipped", reason: "Dose held" },
};

// ---------------------------------------------------------------- small helpers

/** Accept 'YYYY-MM-DDTHH:MM' (optionally with seconds) and return the minute-precision local string. */
export function normalizeLocalDateTime(value, label = "scheduled_for") {
  const s = String(value ?? "").trim().replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) throw badRequest(`${label} must be a local date and time like 2026-12-01T08:00`);
  const out = s.slice(0, 16);
  const d = new Date(`${out}:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 16) !== out) throw badRequest(`${label} is not a valid date and time`);
  return out;
}

export function assertDate(value, label = "date") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""))) throw badRequest(`${label} must be YYYY-MM-DD`);
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw badRequest(`${label} is not a valid date`);
  return value;
}

export function patientTimezone(db, patientId) {
  return db.prepare("SELECT timezone FROM patients WHERE id = ?").get(patientId)?.timezone || "America/New_York";
}

export function medicationRole(db, caregiverId, patientId) {
  return db.prepare("SELECT medication_role FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId)?.medication_role ?? "reminder";
}

/**
 * Statuses a caregiver may record, from caregiver_patients.medication_role.
 * reminder: may remind and record what they observed; assist: may also help the patient take it;
 * administer: may also administer.
 */
export function allowedStatusesForRole(role) {
  const base = ["reminder_given", "taken", "refused", "missed", "held", "unavailable"];
  if (role === "administer") return ["administered", "assisted", ...base];
  if (role === "assist") return ["assisted", ...base];
  return base;
}

function roleError(status, role) {
  if (status === "administered")
    return new AppError(403, "forbidden", `"Administered" can only be recorded by a caregiver whose medication role is "administer" (your role: ${role}). Record what you observed instead, for example "Taken" or "Reminder given".`);
  return new AppError(403, "forbidden", `"${STATUS_LABELS[status]}" is not permitted for your medication role (${role}).`);
}

const fmtDuration = (mins) => {
  const m = Math.abs(Math.round(mins));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h} h${r ? ` ${r} min` : ""}` : `${r} min`;
};

export function getMedicationRow(db, patientId, medicationId) {
  const med = plain(db.prepare("SELECT * FROM medications WHERE id = ? AND patient_id = ?").get(medicationId, patientId));
  if (!med) throw notFound("Medication not found for this patient");
  return withDoseUnits(med);
}

const UNIT_RE = /\b(\d+(?:\.\d+)?|\d+\/\d+|one|two|three|four|half a|half|one-half)\s*(tablets?|tabs?|capsules?|caps?|pills?|puffs?|patch(?:es)?|auto-?injectors?|injectors?|pens?|drops?|sprays?|suppositor(?:y|ies)|packets?|lozenges?)\b/;
const WORD_QTY = { one: 1, two: 2, three: 3, four: 4, half: 0.5, "half a": 0.5, "one-half": 0.5 };
const UNIT_PLURAL = { tab: "tablets", tabs: "tablets", tablet: "tablets", cap: "capsules", caps: "capsules", capsule: "capsules", pill: "pills", puff: "puffs", patch: "patches", injector: "injectors", "auto-injector": "auto-injectors", autoinjector: "auto-injectors", pen: "pens", drop: "drops", spray: "sprays", suppository: "suppositories", packet: "packets", lozenge: "lozenges" };

/**
 * Units per dose: the structured value when documented, otherwise a deterministic parse of the
 * documented dose or directions (e.g. "500 mg (1 tablet)", "2.5 mg (1/2 tablet)"). Never guessed.
 */
export function withDoseUnits(med) {
  if (!med || "units_basis" in med) return med;
  if (med.units_per_dose != null) return { ...med, units_basis: "documented" };
  for (const text of [med.dose, med.sig]) {
    const m = normalizeText(text ?? "").match(UNIT_RE);
    if (!m) continue;
    const raw = m[1];
    const value = WORD_QTY[raw] ?? (raw.includes("/") ? Number(raw.split("/")[0]) / Number(raw.split("/")[1]) : Number(raw));
    if (!(value > 0)) continue;
    const unit = UNIT_PLURAL[m[2]] ?? (m[2].endsWith("s") ? m[2] : `${m[2]}s`);
    return { ...med, units_per_dose: value, quantity_unit: med.quantity_unit ?? unit, units_basis: `parsed from the documented dose "${text}"` };
  }
  return { ...med, units_basis: null };
}

/** Is this medication in force on a given local date? */
export function isMedActiveOn(med, date) {
  if (med.record_status === "superseded" || med.record_status === "inactive") return false;
  if (med.discontinued_date && date >= med.discontinued_date) return false;
  if (med.start_date && date < med.start_date) return false;
  if (med.end_date && date > med.end_date) return false;
  return true;
}

/** Current (not ended) medications, including ones that have not started yet. */
export function isCurrentMedication(med, today) {
  if (!["active", "needs_review", "conflict"].includes(med.record_status)) return false;
  if (med.discontinued_date && med.discontinued_date <= today) return false;
  if (med.end_date && med.end_date < today) return false;
  return true;
}

/** Recording is blocked for disputed or unverified medication records. */
export function blockedReason(med) {
  if (med.record_status === "conflict") return `Sources disagree about ${med.name}. Resolve the open discrepancy with the prescriber or pharmacist before recording doses.`;
  if (med.record_status === "needs_review") return `${med.name} has not been verified against its source document. Review it before recording doses.`;
  if (med.record_status === "superseded" || med.record_status === "inactive") return `${med.name} is no longer active.`;
  return null;
}

// ---------------------------------------------------------------- documented meal times

const MEAL_PATTERNS = {
  breakfast: /\bbreakfast\b/,
  lunch: /\blunch\b/,
  dinner: /\b(dinner|supper|evening meal)\b/,
  snack: /\bsnack\b/,
  bedtime: /\b(bed ?time|goes to bed|to bed|lights out)\b/,
};

/** Meal and bedtime clock times documented in preferences (routine/sleep), used for meal-anchored doses. */
export function documentedMealTimes(db, patientId) {
  const prefs = plainAll(
    db
      .prepare(
        "SELECT id, category, item, details, time_of_day FROM preferences WHERE patient_id = ? AND time_of_day IS NOT NULL AND record_status IN ('active','needs_review') ORDER BY created_at",
      )
      .all(patientId),
  ).filter((p) => /^\d{2}:\d{2}$/.test(p.time_of_day));
  const out = {};
  for (const field of ["item", "details"]) {
    for (const p of prefs) {
      const text = normalizeText(p[field] ?? "");
      for (const [k, re] of Object.entries(MEAL_PATTERNS)) {
        if (!out[k] && re.test(text)) out[k] = { time: p.time_of_day, preference_id: p.id, source: p.item };
      }
    }
  }
  return out;
}

function timingLabel(s, mealTimes) {
  const days = parseJson(s.days_of_week_json);
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const dayText = Array.isArray(days) && days.length && days.length < 7 ? ` (${days.map((d) => dayNames[d]).join(", ")})` : "";
  if (s.time_of_day) return `${s.time_of_day}${dayText}`;
  if (s.meal_anchor) {
    const off = s.anchor_offset_minutes ?? 0;
    const rel = off === 0 ? `with ${s.meal_anchor}` : `${fmtDuration(off)} ${off < 0 ? "before" : "after"} ${s.meal_anchor}`;
    const anchor = mealTimes[s.meal_anchor];
    const resolved = anchor ? ` (about ${fromMinutes(toMinutes(anchor.time) + off)})` : ` (${s.meal_anchor} time not documented)`;
    return `${rel}${resolved}${dayText}`;
  }
  return `time not documented${dayText}`;
}

function scheduleShape(s, mealTimes) {
  let resolved = s.time_of_day ?? null;
  if (!resolved && s.meal_anchor && mealTimes[s.meal_anchor]) resolved = fromMinutes(toMinutes(mealTimes[s.meal_anchor].time) + (s.anchor_offset_minutes ?? 0));
  return {
    id: s.id,
    time_of_day: s.time_of_day,
    meal_anchor: s.meal_anchor,
    anchor_offset_minutes: s.anchor_offset_minutes,
    days_of_week: parseJson(s.days_of_week_json),
    start_date: s.start_date,
    end_date: s.end_date,
    dose_text: s.dose_text,
    documented: Boolean(s.documented),
    notes: s.notes,
    resolved_time: resolved,
    time_basis: s.time_of_day ? "documented_time" : resolved ? "documented_meal_time" : "not_documented",
    timing_label: timingLabel(s, mealTimes),
  };
}

// ---------------------------------------------------------------- medication records for display

function medicationSources(db, medId) {
  const rows = plainAll(
    db
      .prepare(
        `SELECT d.id AS document_id, d.title, d.original_filename AS filename, d.category, d.document_date, c.page_number AS page
         FROM fact_sources fs JOIN source_citations c ON c.id = fs.citation_id JOIN documents d ON d.id = c.document_id
         WHERE fs.fact_table = 'medications' AND fs.fact_id = ? ORDER BY d.document_date DESC`,
      )
      .all(medId),
  );
  const byDoc = new Map();
  for (const r of rows) {
    const cur = byDoc.get(r.document_id) ?? { document_id: r.document_id, title: r.title || r.filename, filename: r.filename, category: r.category, document_date: r.document_date, pages: [], is_prescription_source: PRESCRIPTION_CATEGORIES.has(r.category) };
    if (r.page && !cur.pages.includes(r.page)) cur.pages.push(r.page);
    byDoc.set(r.document_id, cur);
  }
  return [...byDoc.values()].map((d) => ({ ...d, url: documentUrl(d.document_id, d.pages[0] ?? null) }));
}

function medicationDiscrepancies(db, patientId, med) {
  const keys = [med.name, med.generic_name, med.brand_name, String(med.name ?? "").split(/\s+/)[0]].filter(Boolean).map((k) => normalizeText(k));
  const ph = keys.map(() => "?").join(",");
  return plainAll(
    db
      .prepare(
        `SELECT id, field, description, severity, entity_key FROM discrepancies
         WHERE patient_id = ? AND status = 'open' AND entity_type = 'medication' AND (entity_id = ? OR lower(entity_key) IN (${ph}))
         ORDER BY CASE severity WHEN 'safety_critical' THEN 0 WHEN 'important' THEN 1 ELSE 2 END`,
      )
      .all(patientId, med.id, ...keys),
  );
}

/** Full display/agent shape for one medication. */
export function medicationDetail(db, patientId, med, { mealTimes = documentedMealTimes(db, patientId), today } = {}) {
  const schedules = plainAll(db.prepare("SELECT * FROM medication_schedules WHERE medication_id = ? ORDER BY COALESCE(time_of_day, '99:99'), created_at").all(med.id));
  const shaped = schedules.map((s) => scheduleShape(s, mealTimes));
  const blocked = blockedReason(med);
  return {
    id: med.id,
    name: med.name,
    generic_name: med.generic_name,
    brand_name: med.brand_name,
    strength: med.strength,
    dose: med.dose,
    form: med.form,
    route: med.route,
    frequency_text: med.frequency_text,
    sig: med.sig,
    purpose: med.purpose,
    prescriber_name: med.prescriber_name,
    pharmacy_name: med.pharmacy_name,
    start_date: med.start_date,
    end_date: med.end_date,
    discontinued_date: med.discontinued_date,
    discontinued_reason: med.discontinued_reason,
    prn: Boolean(med.prn),
    prn_indication: med.prn_indication,
    prn_min_interval_hours: med.prn_min_interval_hours,
    prn_max_doses_per_day: med.prn_max_doses_per_day,
    max_daily_dose: med.max_daily_dose,
    food_instructions: med.food_instructions,
    special_instructions: med.special_instructions,
    quantity_unit: withDoseUnits(med).quantity_unit,
    units_per_dose: withDoseUnits(med).units_per_dose,
    units_basis: withDoseUnits(med).units_basis,
    record_status: med.record_status,
    origin: med.origin,
    not_started_yet: Boolean(today && med.start_date && med.start_date > today),
    schedule: shaped.filter((s) => s.documented),
    undocumented_schedule_rows: shaped.filter((s) => !s.documented).length,
    times_label: med.prn ? `As needed${med.prn_indication ? ` for ${med.prn_indication}` : ""}` : shaped.filter((s) => s.documented).map((s) => s.timing_label).join("; ") || "No documented administration times",
    recordable: !blocked,
    blocked_reason: blocked,
    citations: citationsFor(db, "medications", med.id),
    source_documents: medicationSources(db, med.id),
    discrepancies: medicationDiscrepancies(db, patientId, med),
  };
}

export function listCurrentMedications(db, patientId, { today }) {
  const meds = plainAll(db.prepare("SELECT * FROM medications WHERE patient_id = ? ORDER BY prn, lower(name)").all(patientId)).filter((m) => isCurrentMedication(m, today));
  const mealTimes = documentedMealTimes(db, patientId);
  return meds.map((m) => medicationDetail(db, patientId, m, { mealTimes, today }));
}

export function listDiscontinuedMedications(db, patientId, { today }) {
  const meds = plainAll(db.prepare("SELECT * FROM medications WHERE patient_id = ? ORDER BY COALESCE(discontinued_date, end_date, updated_at) DESC").all(patientId)).filter(
    (m) => !isCurrentMedication(m, today),
  );
  return meds.map((m) => ({
    id: m.id,
    name: m.name,
    strength: m.strength,
    dose: m.dose,
    route: m.route,
    sig: m.sig,
    purpose: m.purpose,
    prescriber_name: m.prescriber_name,
    start_date: m.start_date,
    end_date: m.end_date,
    discontinued_date: m.discontinued_date,
    discontinued_reason: m.discontinued_reason,
    record_status: m.record_status,
    ended_because:
      m.discontinued_date ? "discontinued" : m.record_status === "superseded" ? "superseded by a newer record" : m.record_status === "inactive" ? "inactive" : m.end_date ? "course ended" : "not current",
    citations: citationsFor(db, "medications", m.id),
    source_documents: medicationSources(db, m.id),
  }));
}

// ---------------------------------------------------------------- schedule expansion

/**
 * Expand documented administration times (medication_schedules with documented = 1) into dose
 * occurrences for a date range, joined with schedule tasks (tasks.linked_table = 'medications')
 * and recorded events. PRN medications have no scheduled occurrences.
 * scheduled_for is the linked task's start time when a task exists, else the documented time.
 */
export function medicationOccurrences(db, patientId, { startDate, endDate, medicationId = null, role = "reminder" }) {
  assertDate(startDate, "start_date");
  assertDate(endDate, "end_date");
  if (endDate < startDate) throw badRequest("end_date must not be before start_date");
  const mealTimes = documentedMealTimes(db, patientId);
  const meds = plainAll(db.prepare(`SELECT * FROM medications WHERE patient_id = ? AND prn = 0 ${medicationId ? "AND id = ?" : ""}`).all(...[patientId, medicationId].filter(Boolean)));
  const medIds = new Set(meds.map((m) => m.id));
  const schedules = plainAll(db.prepare("SELECT * FROM medication_schedules WHERE patient_id = ? AND documented = 1").all(patientId)).filter((s) => medIds.has(s.medication_id));
  const tasks = plainAll(
    db
      .prepare(
        `SELECT t.id, t.start_at, t.status, t.status_reason, t.linked_id, t.title, t.constraint_type, t.caregiver_id FROM tasks t
         WHERE t.patient_id = ? AND t.linked_table = 'medications' AND t.status != 'cancelled' AND substr(t.start_at, 1, 10) BETWEEN ? AND ? ORDER BY t.start_at`,
      )
      .all(patientId, startDate, endDate),
  ).filter((t) => medIds.has(t.linked_id));
  const events = plainAll(
    db
      .prepare(
        `SELECT e.*, c.name AS recorded_by_name FROM medication_events e LEFT JOIN caregivers c ON c.id = e.recorded_by
         WHERE e.patient_id = ? AND e.scheduled_for BETWEEN ? AND ?`,
      )
      .all(patientId, `${startDate}T00:00`, `${endDate}T23:59`),
  );
  const eventByKey = new Map(events.map((e) => [`${e.medication_id}|${e.scheduled_for}`, e]));
  const eventByTask = new Map(events.filter((e) => e.task_id).map((e) => [e.task_id, e]));
  const allowed = allowedStatusesForRole(role);

  const out = [];
  for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
    for (const med of meds) {
      if (!isMedActiveOn(med, d)) continue;
      const occs = [];
      for (const s of schedules.filter((x) => x.medication_id === med.id)) {
        if (s.start_date && d < s.start_date) continue;
        if (s.end_date && d > s.end_date) continue;
        const days = parseJson(s.days_of_week_json);
        if (Array.isArray(days) && days.length && !days.includes(dayOfWeek(d))) continue;
        const sh = scheduleShape(s, mealTimes);
        occs.push({ schedule: sh, time: sh.resolved_time, task: null });
      }
      // Match schedule tasks to documented occurrences: exact time first, then nearest within 2 h, then in order.
      const dayTasks = tasks.filter((t) => t.linked_id === med.id && t.start_at.slice(0, 10) === d);
      const unmatched = new Set(dayTasks);
      for (const o of occs) {
        if (!o.time) continue;
        const exact = dayTasks.find((t) => unmatched.has(t) && t.start_at === `${d}T${o.time}`);
        if (exact) {
          o.task = exact;
          unmatched.delete(exact);
        }
      }
      for (const o of occs) {
        if (o.task || !o.time) continue;
        let best = null;
        for (const t of unmatched) {
          const gap = Math.abs(diffMinutesLocal(`${d}T${o.time}`, t.start_at));
          if (gap <= 120 && (!best || gap < best.gap)) best = { t, gap };
        }
        if (best) {
          o.task = best.t;
          unmatched.delete(best.t);
        }
      }
      for (const o of occs) {
        if (o.task || o.time) continue;
        const next = [...unmatched][0];
        if (next) {
          o.task = next;
          unmatched.delete(next);
        }
      }
      for (const t of unmatched) occs.push({ schedule: null, time: t.start_at.slice(11, 16), task: t });

      for (const o of occs) {
        const scheduledFor = o.task ? o.task.start_at : o.time ? `${d}T${o.time}` : null;
        const event =
          (o.task && eventByTask.get(o.task.id)) ||
          (scheduledFor && eventByKey.get(`${med.id}|${scheduledFor}`)) ||
          (o.time && eventByKey.get(`${med.id}|${d}T${o.time}`)) ||
          null;
        const blocked = blockedReason(med);
        out.push({
          medication_id: med.id,
          medication_name: med.name,
          strength: med.strength,
          dose: o.schedule?.dose_text || med.dose,
          route: med.route,
          form: med.form,
          date: d,
          time: o.task ? o.task.start_at.slice(11, 16) : o.time,
          scheduled_for: scheduledFor,
          timing_label: o.schedule ? o.schedule.timing_label : `${o.time} (scheduled task)`,
          time_basis: o.schedule ? o.schedule.time_basis : "schedule_task",
          schedule_id: o.schedule?.id ?? null,
          food_instructions: med.food_instructions,
          special_instructions: med.special_instructions,
          sig: med.sig,
          record_status: med.record_status,
          task: o.task ? { id: o.task.id, status: o.task.status, status_reason: o.task.status_reason, start_at: o.task.start_at, constraint_type: o.task.constraint_type } : null,
          event: event
            ? { id: event.id, status: event.status, status_label: STATUS_LABELS[event.status], recorded_at: event.recorded_at, recorded_by: event.recorded_by, recorded_by_name: event.recorded_by_name, note: event.note }
            : null,
          recordable: !event && !blocked && Boolean(scheduledFor),
          blocked_reason: blocked ?? (scheduledFor ? null : "No documented clock time and no scheduled task for this dose. Ask the prescriber or care manager to document the time."),
          allowed_statuses: blocked ? [] : allowed,
        });
      }
    }
  }
  out.sort((a, b) => `${a.date}T${a.time ?? "99:99"}`.localeCompare(`${b.date}T${b.time ?? "99:99"}`) || a.medication_name.localeCompare(b.medication_name));
  return { occurrences: out, meal_times: mealTimes };
}

// ---------------------------------------------------------------- recording dose status

function eventShape(e) {
  if (!e) return null;
  return {
    id: e.id,
    medication_id: e.medication_id,
    task_id: e.task_id,
    scheduled_for: e.scheduled_for,
    status: e.status,
    status_label: STATUS_LABELS[e.status],
    recorded_by: e.recorded_by,
    recorded_at: e.recorded_at,
    note: e.note,
    units_taken: e.units_taken,
    actor: e.actor ?? null,
    warnings: parseJson(e.warnings_json, []),
  };
}

function guidanceFor(status, med) {
  const who = [med.prescriber_name && `the prescriber (${med.prescriber_name})`, med.pharmacy_name && `the pharmacy (${med.pharmacy_name})`].filter(Boolean).join(" or ") || "the prescriber or pharmacist";
  if (status === "reminder_given") return "Recorded that a reminder was given. This does not confirm the dose was taken.";
  if (["missed", "refused", "held", "unavailable"].includes(status))
    return `Recorded. This app does not advise what to do about a ${status === "unavailable" ? "dose that is unavailable" : `${status} dose`}. If you are unsure, contact ${who}.`;
  return "Recorded.";
}

function replayByClientOp(db, patientId, clientOpId) {
  if (!clientOpId) return null;
  const prior = plain(db.prepare("SELECT * FROM medication_events WHERE client_op_id = ?").get(clientOpId));
  if (!prior) return null;
  if (prior.patient_id !== patientId) throw conflict("This operation id was already used for a different record.");
  const task = prior.task_id ? plain(db.prepare("SELECT id, status, status_reason, completed_at FROM tasks WHERE id = ?").get(prior.task_id)) : null;
  return { event: eventShape(prior), task, replayed: true };
}

/**
 * Record the status of one scheduled dose and update its linked schedule task.
 * Contract (docs/architecture/contracts.md): recordMedicationStatus({ db, patientId, caregiverId,
 * medicationId, scheduledFor, status, note, taskId, clientOpId }).
 * Throws AppError (bad_request / forbidden / conflict / not_found) when the record is not allowed.
 */
export function recordMedicationStatus({ db, patientId, caregiverId, medicationId, scheduledFor, status, note = null, taskId = null, clientOpId = null, actor = "caregiver", now = null }) {
  if (!MED_STATUSES.includes(status)) throw badRequest(`Unknown status. Use one of: ${MED_STATUSES.join(", ")}`);
  const replay = replayByClientOp(db, patientId, clientOpId);
  if (replay) return replay;
  const when = normalizeLocalDateTime(scheduledFor);
  const med = getMedicationRow(db, patientId, medicationId);
  if (med.prn) throw badRequest(`${med.name} is an as-needed (PRN) medication. Record it with record_prn_dose.`);
  const blocked = blockedReason(med);
  if (blocked) throw conflict(blocked, { record_status: med.record_status });
  if (!isMedActiveOn(med, when.slice(0, 10))) throw badRequest(`${med.name} is not active on ${when.slice(0, 10)} (not started, ended or discontinued).`);
  const role = medicationRole(db, caregiverId, patientId);
  if (!allowedStatusesForRole(role).includes(status)) throw roleError(status, role);

  const nowLocal = now ?? localNow(patientTimezone(db, patientId)).local;
  if (diffMinutesLocal(nowLocal, when) > MAX_EARLY_MINUTES) throw badRequest("That dose is more than 12 hours in the future. Record a dose status close to its scheduled time.");
  if (status === "missed" && when > nowLocal) throw badRequest("A dose can only be recorded as missed after its scheduled time.");

  // The dose must be a documented occurrence or a scheduled medication task.
  const { occurrences } = medicationOccurrences(db, patientId, { startDate: when.slice(0, 10), endDate: when.slice(0, 10), medicationId: med.id, role });
  let occ = occurrences.find((o) => o.scheduled_for === when && (!taskId || o.task?.id === taskId));
  if (!occ && taskId) {
    const t = plain(db.prepare("SELECT id, linked_table, linked_id, start_at FROM tasks WHERE id = ? AND patient_id = ?").get(taskId, patientId));
    if (!t) throw notFound("Task not found for this patient");
    if (t.linked_table !== "medications" || t.linked_id !== med.id) throw badRequest("That task is not a dose of this medication.");
    occ = occurrences.find((o) => o.task?.id === taskId);
    if (occ && occ.scheduled_for !== when) throw badRequest(`That task is scheduled for ${occ.scheduled_for}, not ${when}.`);
  }
  if (!occ) throw badRequest(`There is no documented or scheduled dose of ${med.name} at ${when.replace("T", " ")}.`);
  const task = occ.task;

  const recordedAt = nowIso();
  const event = transaction(db, () => {
    const dup =
      plain(db.prepare("SELECT * FROM medication_events WHERE medication_id = ? AND scheduled_for = ?").get(med.id, when)) ||
      (task ? plain(db.prepare("SELECT * FROM medication_events WHERE task_id = ?").get(task.id)) : null);
    if (dup) throw conflict(`"${STATUS_LABELS[dup.status]}" is already recorded for this dose.`, { existing_event: eventShape(dup) });
    const id = newId();
    try {
      db.prepare(
        `INSERT INTO medication_events(id, patient_id, medication_id, task_id, scheduled_for, status, recorded_by, recorded_at, note, units_taken, client_op_id, actor)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(id, patientId, med.id, task?.id ?? null, when, status, caregiverId ?? null, recordedAt, note, INTAKE_STATUSES.has(status) ? (med.units_per_dose ?? null) : null, clientOpId, actor);
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw conflict("A status is already recorded for this dose.");
      throw e;
    }
    if (task) {
      const eff = TASK_EFFECT[status];
      const reason = note ? `${eff.reason}. Note: ${String(note).slice(0, 300)}` : eff.reason;
      db.prepare(
        `UPDATE tasks SET status = ?, status_reason = ?, completed_at = ?, completed_by = ?, version = version + 1, updated_at = ? WHERE id = ? AND patient_id = ?`,
      ).run(eff.status, reason, eff.status === "completed" ? recordedAt : null, eff.status === "completed" ? (caregiverId ?? null) : null, recordedAt, task.id, patientId);
    }
    refreshQuantityCache(db, med.id);
    return plain(db.prepare("SELECT * FROM medication_events WHERE id = ?").get(id));
  });
  const taskRow = task ? plain(db.prepare("SELECT id, status, status_reason, completed_at FROM tasks WHERE id = ?").get(task.id)) : null;
  return {
    event: eventShape(event),
    task: taskRow,
    medication: { id: med.id, name: med.name },
    message: guidanceFor(status, med),
    intake_confirmed: INTAKE_STATUSES.has(status),
  };
}

// ---------------------------------------------------------------- PRN (as needed)

function prnIntakeTimes(db, medId) {
  return plainAll(
    db
      .prepare(
        `SELECT e.id, e.scheduled_for, e.status, e.units_taken, e.recorded_at, c.name AS recorded_by_name FROM medication_events e
         LEFT JOIN caregivers c ON c.id = e.recorded_by WHERE e.medication_id = ? AND e.status IN ('taken','assisted','administered') ORDER BY e.scheduled_for`,
      )
      .all(medId),
  );
}

/**
 * Deterministic check of a PRN dose at `at` against the documented minimum interval and maximum
 * doses per day. Returns warnings only; never advice.
 */
export function evaluatePrnDose(med, priorDoses, at) {
  const warnings = [];
  const times = priorDoses.map((d) => d.scheduled_for).sort();
  if (med.prn_min_interval_hours != null) {
    const minMins = med.prn_min_interval_hours * 60;
    for (const t of times) {
      const gap = Math.abs(diffMinutesLocal(t, at));
      if (gap < minMins) {
        warnings.push({
          code: "min_interval",
          message: `The documented minimum interval is ${med.prn_min_interval_hours} hours. Another dose is recorded at ${t.replace("T", " ")}, ${fmtDuration(gap)} ${t <= at ? "before" : "after"} this one.`,
        });
        break;
      }
    }
  }
  if (med.prn_max_doses_per_day != null) {
    const all = [...times, at].sort();
    // Every 24-hour window that starts at a dose at or before `at` and still contains `at`.
    let maxIn24 = 0;
    for (const s of all) {
      if (s > at || diffMinutesLocal(s, at) >= 1440) continue;
      maxIn24 = Math.max(maxIn24, all.filter((t) => t >= s && diffMinutesLocal(s, t) < 1440).length);
    }
    const sameDay = all.filter((t) => t.slice(0, 10) === at.slice(0, 10)).length;
    if (maxIn24 > med.prn_max_doses_per_day || sameDay > med.prn_max_doses_per_day) {
      warnings.push({
        code: "max_per_day",
        message: `The documented maximum is ${med.prn_max_doses_per_day} dose${med.prn_max_doses_per_day === 1 ? "" : "s"} per day. This would be dose ${Math.max(maxIn24, sameDay)} ${sameDay >= maxIn24 ? `on ${at.slice(0, 10)}` : "within 24 hours"}.`,
      });
    }
  }
  return warnings;
}

/** Last dose and documented limits for a PRN medication, as facts (no advice). */
export function prnStatus(db, med, nowLocal) {
  const doses = prnIntakeTimes(db, med.id).filter((d) => d.scheduled_for <= nowLocal);
  const last = doses.at(-1) ?? null;
  const since24 = addMinutesLocal(nowLocal, -1440);
  const last24 = doses.filter((d) => d.scheduled_for > since24).length;
  const today = doses.filter((d) => d.scheduled_for.slice(0, 10) === nowLocal.slice(0, 10)).length;
  const minutesSince = last ? diffMinutesLocal(last.scheduled_for, nowLocal) : null;
  const intervalEnds = last && med.prn_min_interval_hours != null ? addMinutesLocal(last.scheduled_for, Math.round(med.prn_min_interval_hours * 60)) : null;
  const notes = [];
  if (med.prn_min_interval_hours == null) notes.push("No minimum interval between doses is documented.");
  if (med.prn_max_doses_per_day == null) notes.push("No maximum number of doses per day is documented.");
  return {
    medication_id: med.id,
    last_dose: last ? { at: last.scheduled_for, status: last.status, status_label: STATUS_LABELS[last.status], units: last.units_taken, recorded_by_name: last.recorded_by_name } : null,
    minutes_since_last_dose: minutesSince,
    doses_last_24h: last24,
    doses_today: today,
    min_interval_hours: med.prn_min_interval_hours,
    max_doses_per_day: med.prn_max_doses_per_day,
    max_daily_dose: med.max_daily_dose,
    documented_interval_ends_at: intervalEnds,
    within_documented_interval: intervalEnds ? nowLocal < intervalEnds : null,
    at_documented_daily_max: med.prn_max_doses_per_day != null ? last24 >= med.prn_max_doses_per_day || today >= med.prn_max_doses_per_day : null,
    notes,
    disclaimer: "These are documented limits and recorded doses only. This app does not advise whether to give a dose; ask the prescriber or pharmacist.",
  };
}

/**
 * Record an as-needed dose. If it would exceed a documented limit the dose is NOT recorded unless
 * confirmLimitExceeded is true (the caregiver confirms the dose was already given); the record then
 * keeps the warnings.
 */
export async function recordPrnDose({ db, patientId, caregiverId, medicationId, takenAt, status = "taken", units = null, note = null, confirmLimitExceeded = false, clientOpId = null, actor = "caregiver", now = null }) {
  if (!PRN_STATUSES.includes(status)) throw badRequest(`PRN doses are recorded as ${PRN_STATUSES.join(", ")}.`);
  const replay = replayByClientOp(db, patientId, clientOpId);
  if (replay) return { recorded: true, ...replay };
  const med = getMedicationRow(db, patientId, medicationId);
  if (!med.prn) throw badRequest(`${med.name} is a scheduled medication. Use record_medication_status for scheduled doses.`);
  const blocked = blockedReason(med);
  if (blocked) throw conflict(blocked, { record_status: med.record_status });
  const nowLocal = now ?? localNow(patientTimezone(db, patientId)).local;
  const at = takenAt ? normalizeLocalDateTime(takenAt, "taken_at") : nowLocal;
  if (!isMedActiveOn(med, at.slice(0, 10))) throw badRequest(`${med.name} is not active on ${at.slice(0, 10)}.`);
  if (diffMinutesLocal(nowLocal, at) > 5) throw badRequest("A PRN dose can only be recorded after it was given.");
  if (diffMinutesLocal(at, nowLocal) > 7 * 1440) throw badRequest("That time is more than 7 days ago.");
  const role = medicationRole(db, caregiverId, patientId);
  if (!allowedStatusesForRole(role).includes(status)) throw roleError(status, role);
  if (units != null && !(units > 0 && units <= 100)) throw badRequest("units must be a positive number");

  const prior = prnIntakeTimes(db, med.id);
  if (prior.some((p) => p.scheduled_for === at)) throw conflict("A dose of this medication is already recorded at that exact time.");
  const warnings = evaluatePrnDose(med, prior, at);
  if (warnings.length && !confirmLimitExceeded) {
    return {
      recorded: false,
      requires_confirmation: true,
      warnings,
      prn_status: prnStatus(db, med, nowLocal),
      message: "Not recorded yet: this dose would exceed a documented limit. If the dose was already given, confirm to record it; the record will keep this warning. Contact the prescriber or pharmacist with any questions.",
    };
  }
  const event = transaction(db, () => {
    const id = newId();
    db.prepare(
      `INSERT INTO medication_events(id, patient_id, medication_id, task_id, scheduled_for, status, recorded_by, recorded_at, note, units_taken, client_op_id, actor, warnings_json)
       VALUES (?,?,?,NULL,?,?,?,?,?,?,?,?,?)`,
    ).run(id, patientId, med.id, at, status, caregiverId ?? null, nowIso(), note, units ?? med.units_per_dose ?? null, clientOpId, actor, warnings.length ? toJson(warnings) : null);
    refreshQuantityCache(db, med.id);
    return plain(db.prepare("SELECT * FROM medication_events WHERE id = ?").get(id));
  });
  if (warnings.length) await notifyBestEffort({ db, caregiverId, patientId, med, event, warnings });
  return {
    recorded: true,
    event: eventShape(event),
    warnings,
    prn_status: prnStatus(db, med, nowLocal),
    message: warnings.length ? "Recorded with a documented-limit warning. Contact the prescriber or pharmacist with any questions." : "Recorded.",
  };
}

async function notifyBestEffort({ db, caregiverId, patientId, med, event, warnings }) {
  try {
    const mod = await import("../notifications/index.js");
    if (typeof mod.notify !== "function") return;
    await mod.notify({
      db,
      caregiverId,
      patientId,
      kind: "medication_prn_limit",
      title: `${med.name}: documented limit exceeded`,
      body: warnings.map((w) => w.message).join(" "),
      severity: "warning",
      dedupeKey: `prn-limit:${event.id}`,
      related: { table: "medication_events", id: event.id },
    });
  } catch {
    // Notifications module not available; the warning is still stored on the event.
  }
}

// ---------------------------------------------------------------- quantity and refills

export function recordInventoryCount({ db, patientId, caregiverId, medicationId, count, note = null, countedAt = null }) {
  const med = getMedicationRow(db, patientId, medicationId);
  if (!(Number.isFinite(count) && count >= 0 && count <= 100000)) throw badRequest("count must be a number between 0 and 100000");
  const at = countedAt ?? nowIso();
  const id = newId();
  transaction(db, () => {
    db.prepare("INSERT INTO medication_inventory_counts(id, patient_id, medication_id, count, counted_at, counted_by, note, last_event_rowid) VALUES (?,?,?,?,?,?,?,(SELECT COALESCE(MAX(rowid), 0) FROM medication_events WHERE medication_id = ?))").run(
      id,
      patientId,
      med.id,
      count,
      at,
      caregiverId ?? null,
      note,
      med.id,
    );
    refreshQuantityCache(db, med.id);
  });
  return { inventory_count: { id, medication_id: med.id, count, counted_at: at, note }, quantity: computeQuantity(db, getMedicationRow(db, patientId, med.id)) };
}

/**
 * Remaining quantity: the latest caregiver inventory count overrides; otherwise dispensed quantity
 * minus doses recorded in this app (using units per dose when documented). Unknown stays unknown.
 */
export function computeQuantity(db, rawMed) {
  const med = withDoseUnits(rawMed);
  const base = { medication_id: med.id, name: med.name, unit: med.quantity_unit, units_per_dose: med.units_per_dose, units_basis: med.units_basis };
  const count = plain(db.prepare("SELECT * FROM medication_inventory_counts WHERE medication_id = ? ORDER BY counted_at DESC, rowid DESC LIMIT 1").get(med.id));
  const intake = plainAll(db.prepare("SELECT rowid AS event_order, units_taken, recorded_at, scheduled_for, status FROM medication_events WHERE medication_id = ? AND status IN ('taken','assisted','administered')").all(med.id));
  const reminders = plainAll(db.prepare("SELECT rowid AS event_order, recorded_at, scheduled_for FROM medication_events WHERE medication_id = ? AND status = 'reminder_given'").all(med.id));

  let baseline;
  let since;
  let remindersSince;
  if (count) {
    baseline = { kind: "inventory_count", quantity: count.count, as_of: count.counted_at, label: `Caregiver count of ${count.count} on ${count.counted_at.slice(0, 10)}` };
    const afterCount = event => event.recorded_at > count.counted_at ||
      (event.recorded_at === count.counted_at && count.last_event_rowid != null && event.event_order > count.last_event_rowid);
    since = intake.filter(afterCount);
    remindersSince = reminders.filter(afterCount).length;
  } else if (med.quantity_dispensed != null) {
    const from = med.last_fill_date ?? null;
    baseline = { kind: "dispensed", quantity: med.quantity_dispensed, as_of: from, label: `Dispensed ${med.quantity_dispensed}${med.quantity_unit ? ` ${med.quantity_unit}` : ""}${from ? ` on ${from}` : ""}` };
    since = from ? intake.filter((e) => e.scheduled_for.slice(0, 10) >= from) : intake;
    remindersSince = from ? reminders.filter((e) => e.scheduled_for.slice(0, 10) >= from).length : reminders.length;
  } else {
    return { ...base, quantity: null, status: "unknown", basis: null, explanation: "Unknown: no dispensed quantity or caregiver inventory count is documented. Enter an inventory count to track supply." };
  }
  const missingUnits = since.filter((e) => e.units_taken == null).length;
  const reminderNote = remindersSince ? ` ${remindersSince} reminder-only record${remindersSince === 1 ? " was" : "s were"} not subtracted because intake was not confirmed.` : "";
  if (missingUnits) {
    return {
      ...base,
      quantity: null,
      status: "unknown",
      basis: baseline,
      doses_since_baseline: since.length,
      explanation: `Unknown: ${missingUnits} dose${missingUnits === 1 ? "" : "s"} recorded since the ${baseline.kind === "inventory_count" ? "last count" : "fill"} cannot be converted to units because units per dose are not documented. Enter an inventory count.`,
    };
  }
  const used = since.reduce((s, e) => s + e.units_taken, 0);
  const qty = Math.round((baseline.quantity - used) * 100) / 100;
  if (qty < 0) {
    return {
      ...base,
      quantity: null,
      status: "inconsistent",
      basis: baseline,
      doses_since_baseline: since.length,
      units_subtracted: used,
      explanation: `Recorded doses (${used}) exceed the known supply (${baseline.quantity}). Please enter an inventory count.`,
    };
  }
  return {
    ...base,
    quantity: qty,
    status: "known",
    basis: baseline,
    doses_since_baseline: since.length,
    units_subtracted: used,
    reminder_only_not_subtracted: remindersSince,
    explanation: `${baseline.label}, minus ${used} ${med.quantity_unit ?? "units"} from ${since.length} dose${since.length === 1 ? "" : "s"} recorded in this app since then.${reminderNote}${baseline.kind === "dispensed" ? " Doses given but not recorded here are not subtracted." : ""}`,
  };
}

/** Keep medications.quantity_on_hand as a cache of the computed value (null when unknown). */
export function refreshQuantityCache(db, medId) {
  const med = plain(db.prepare("SELECT * FROM medications WHERE id = ?").get(medId));
  if (!med) return;
  const q = computeQuantity(db, med);
  db.prepare("UPDATE medications SET quantity_on_hand = ?, updated_at = ? WHERE id = ?").run(q.status === "known" ? q.quantity : null, nowIso(), medId);
}

const FREQUENCY_RULES = [
  [/\b(four times (a|per) day|four times daily|q\.?i\.?d\.?)\b/, 4],
  [/\b(three times (a|per) day|three times daily|t\.?i\.?d\.?)\b/, 3],
  [/\b(twice (a |per )?day|twice daily|two times (a|per) day|two times daily|b\.?i\.?d\.?)\b/, 2],
  [/\b(once (a|per) week|weekly|every week)\b/, 1 / 7],
  [/\b(once (a |per )?day|once daily|every day|daily|q\.?d\.?|every morning|every evening|at bedtime|nightly|q\.?h\.?s\.?)\b/, 1],
];

/** Units used per day, from documented schedules (preferred) or a deterministic parse of the documented frequency. */
export function dailyUsage(db, rawMed) {
  const med = withDoseUnits(rawMed);
  if (med.prn) return { units_per_day: null, basis: "prn", explanation: "As needed: daily use depends on how often it is needed." };
  if (med.units_per_dose == null) return { units_per_day: null, basis: null, explanation: "Units per dose are not documented, so daily use is unknown." };
  const schedules = plainAll(db.prepare("SELECT days_of_week_json FROM medication_schedules WHERE medication_id = ? AND documented = 1").all(med.id));
  if (schedules.length) {
    const perWeek = schedules.reduce((s, r) => {
      const days = parseJson(r.days_of_week_json);
      return s + (Array.isArray(days) && days.length ? days.length : 7);
    }, 0);
    const doses = perWeek / 7;
    return { units_per_day: Math.round(doses * med.units_per_dose * 1000) / 1000, doses_per_day: Math.round(doses * 1000) / 1000, basis: "documented_schedule", explanation: `${Math.round(doses * 100) / 100} documented dose(s) per day x ${med.units_per_dose} ${med.quantity_unit ?? "unit(s)"} per dose${med.units_basis && med.units_basis !== "documented" ? ` (${med.units_basis})` : ""}.` };
  }
  const text = normalizeText(`${med.frequency_text ?? ""} ${med.sig ?? ""}`);
  const hours = text.match(/\bevery (\d{1,2}) hours?\b/);
  let perDay = hours ? 24 / Number(hours[1]) : null;
  if (perDay == null) for (const [re, n] of FREQUENCY_RULES) if (re.test(text)) {
    perDay = n;
    break;
  }
  if (perDay == null) return { units_per_day: null, basis: null, explanation: "No documented administration times or recognizable frequency, so daily use is unknown." };
  return { units_per_day: Math.round(perDay * med.units_per_dose * 1000) / 1000, doses_per_day: perDay, basis: "documented_frequency_text", explanation: `Parsed from the documented frequency "${med.frequency_text || med.sig}": ${Math.round(perDay * 100) / 100} dose(s) per day x ${med.units_per_dose} per dose${med.units_basis && med.units_basis !== "documented" ? ` (${med.units_basis})` : ""}.` };
}

/** Deterministic refill prediction for one medication. */
export function refillPrediction(db, rawMed, { today }) {
  const med = withDoseUnits(rawMed);
  const quantity = computeQuantity(db, med);
  const usage = dailyUsage(db, med);
  const out = {
    medication_id: med.id,
    name: med.name,
    prn: Boolean(med.prn),
    quantity,
    usage,
    refills_remaining: med.refills_remaining,
    last_fill_date: med.last_fill_date,
    days_supply: med.days_supply,
    pharmacy_name: med.pharmacy_name,
    prescriber_name: med.prescriber_name,
    documented_next_fill_date: med.last_fill_date && med.days_supply ? addDays(med.last_fill_date, med.days_supply) : null,
    days_remaining: null,
    estimated_run_out_date: null,
    reorder_by: null,
    status: "unknown",
    needs_new_prescription: med.refills_remaining === 0,
    notes: [],
  };
  if (quantity.status === "known" && usage.units_per_day) {
    const days = Math.floor(quantity.quantity / usage.units_per_day);
    out.days_remaining = days;
    out.estimated_run_out_date = addDays(today, days);
    out.reorder_by = addDays(today, Math.max(0, days - REORDER_LEAD_DAYS));
    out.status = days <= 3 ? "urgent" : days <= REORDER_LEAD_DAYS ? "reorder_soon" : "ok";
  } else if (quantity.status === "known" && med.prn && med.prn_max_doses_per_day && med.units_per_dose) {
    const atMax = Math.floor(quantity.quantity / (med.prn_max_doses_per_day * med.units_per_dose));
    out.days_at_documented_max_use = atMax;
    out.notes.push(`As needed: at the documented maximum of ${med.prn_max_doses_per_day} doses per day the current supply would last about ${atMax} days; actual use depends on need.`);
    // Days left for an as-needed medication depend on use, so no run-out date is predicted.
    out.status = quantity.quantity <= 0 ? "urgent" : "unknown";
  } else {
    out.notes.push(quantity.status !== "known" ? quantity.explanation : usage.explanation);
  }
  if (out.needs_new_prescription) out.notes.push("No refills remain: a new prescription will be needed from the prescriber.");
  if (med.refills_remaining == null) out.notes.push("Refills remaining are not documented.");
  out.notes.push(`Reorder-by date uses the app's default ${REORDER_LEAD_DAYS}-day lead time. All figures are estimates from documented quantities and doses recorded in this app.`);
  return out;
}

export function refillPredictions(db, patientId, { today, medicationId = null }) {
  const meds = medicationId
    ? [getMedicationRow(db, patientId, medicationId)]
    : plainAll(db.prepare("SELECT * FROM medications WHERE patient_id = ? ORDER BY lower(name)").all(patientId)).filter((m) => isCurrentMedication(m, today));
  return meds.map((m) => refillPrediction(db, withDoseUnits(m), { today }));
}

// ---------------------------------------------------------------- history

export function medicationHistory(db, patientId, { medicationId = null, startDate = null, endDate = null, limit = 100 }) {
  const where = ["e.patient_id = ?"];
  const args = [patientId];
  if (medicationId) {
    where.push("e.medication_id = ?");
    args.push(medicationId);
  }
  if (startDate) {
    where.push("e.scheduled_for >= ?");
    args.push(`${assertDate(startDate, "start_date")}T00:00`);
  }
  if (endDate) {
    where.push("e.scheduled_for <= ?");
    args.push(`${assertDate(endDate, "end_date")}T23:59`);
  }
  const rows = plainAll(
    db
      .prepare(
        `SELECT e.*, m.name AS medication_name, m.prn, c.name AS recorded_by_name FROM medication_events e
         JOIN medications m ON m.id = e.medication_id LEFT JOIN caregivers c ON c.id = e.recorded_by
         WHERE ${where.join(" AND ")} ORDER BY e.scheduled_for DESC LIMIT ?`,
      )
      .all(...args, Math.min(Math.max(limit, 1), 500)),
  );
  return rows.map((e) => ({ ...eventShape(e), medication_name: e.medication_name, prn: Boolean(e.prn), recorded_by_name: e.recorded_by_name }));
}
