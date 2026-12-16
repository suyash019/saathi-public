// deriveCareRequirements: structured records -> care_requirements (task templates).
//
// Idempotent upsert keyed by care_requirements.derivation_key (origin = 'system'). Requirements whose
// source no longer produces them are deactivated (active = 0), never deleted. Requirements created by
// document ingestion (origin != 'system') are kept; only inconsistent constraint types are
// re-classified (classifyRequirement, rules R1-R5 below), with a classification_note.
//
// Clinical timing comes ONLY from documented fields:
//   medication_schedules.time_of_day                 -> hard, fixed clock time
//   medication_schedules.meal_anchor (+ offset)      -> hard, anchored to that meal's task (dependency)
//   'bedtime' anchor                                 -> fixed time only if a bedtime is documented in preferences
//   medications.prn                                  -> as_needed, never scheduled
//   no documented time                               -> NO tasks; requirement with timing_status 'not_documented'
//   record_status conflict / needs_review            -> tasks generated with status 'blocked' ("clarify before giving")
//   superseded / inactive / ended / discontinued     -> requirement deactivated or bounded by `until`
import { plainAll, transaction } from "../db/connection.js";
import { newId, nowIso, toJson, normalizeText, localNow, addDays, toMinutes, fromMinutes, notFound } from "../lib/util.js";
import { DEFAULT_MEALS, CATEGORIES } from "./categories.js";
import { requirementFromRow, estimateExerciseDuration, defaultDuration, spreadAcrossDay } from "./model.js";
import { isServiceAgreement } from "./availability.js";
import { LOCAL_RE, TIME_RE, intervalOn } from "./time.js";

const COLUMNS = [
  "category",
  "title",
  "description",
  "recurrence_json",
  "duration_minutes",
  "duration_source",
  "fixed_time",
  "preferred_window_json",
  "allowed_window_json",
  "constraint_type",
  "constraint_basis",
  "priority",
  "requires_attention",
  "can_reschedule",
  "can_skip",
  "instructions",
  "linked_table",
  "linked_id",
  "source_table",
  "source_id",
  "caregiver_id",
  "dependencies_json",
  "timing_status",
  "blocked_reason",
  "warnings_json",
  "active",
];

const minDate = (...ds) => ds.filter(Boolean).sort()[0] ?? null;
const maxDate = (...ds) => ds.filter(Boolean).sort().at(-1) ?? null;
const shift = (hhmm, mins) => fromMinutes(toMinutes(hhmm) + mins);
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const joinLines = (...parts) => parts.filter((p) => p && String(p).trim()).join("\n") || null;

/**
 * @param {{db: import('node:sqlite').DatabaseSync, patientId: string, today?: string}} p
 * @returns {{created:number, updated:number, deactivated:number, unchanged:number, reclassified:number, warnings:object[]}}
 */
export function deriveCareRequirements({ db, patientId, today = null }) {
  const patient = db.prepare("SELECT id, timezone FROM patients WHERE id = ?").get(patientId);
  if (!patient) throw notFound("Patient not found");
  today ??= localNow(patient.timezone).date;
  const stats = { created: 0, updated: 0, deactivated: 0, unchanged: 0, reclassified: 0, warnings: [] };

  transaction(db, () => {
    const existing = new Map(
      plainAll(db.prepare("SELECT * FROM care_requirements WHERE patient_id = ? AND derivation_key IS NOT NULL").all(patientId)).map((r) => [r.derivation_key, r]),
    );
    const desired = new Set();
    const now = nowIso();

    const upsert = (key, f) => {
      desired.add(key);
      const row = {
        description: null,
        duration_minutes: null,
        duration_source: null,
        fixed_time: null,
        preferred_window_json: null,
        allowed_window_json: null,
        constraint_basis: null,
        instructions: null,
        linked_table: null,
        linked_id: null,
        source_table: null,
        source_id: null,
        caregiver_id: null,
        dependencies_json: null,
        timing_status: "documented",
        blocked_reason: null,
        warnings_json: null,
        active: 1,
        requires_attention: 1,
        can_reschedule: 1,
        can_skip: 1,
        ...f,
      };
      if (!row.priority) row.priority = CATEGORIES[row.category]?.defaultPriority ?? 3;
      const prev = existing.get(key);
      if (prev) {
        // A caregiver-corrected duration survives re-derivation.
        if (prev.duration_source === "caregiver") {
          row.duration_minutes = prev.duration_minutes;
          row.duration_source = "caregiver";
        }
        const changed = COLUMNS.filter((c) => (prev[c] ?? null) !== (row[c] ?? null));
        if (changed.length) {
          db.prepare(`UPDATE care_requirements SET ${changed.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...changed.map((c) => row[c] ?? null), now, prev.id);
          stats.updated++;
        } else stats.unchanged++;
        return prev.id;
      }
      const id = newId();
      db.prepare(
        `INSERT INTO care_requirements(id, patient_id, origin, derivation_key, created_at, updated_at, ${COLUMNS.join(", ")})
         VALUES (?, ?, 'system', ?, ?, ?, ${COLUMNS.map(() => "?").join(", ")})`,
      ).run(id, patientId, key, now, now, ...COLUMNS.map((c) => row[c] ?? null));
      stats.created++;
      return id;
    };

    const warn = (w) => stats.warnings.push(w);

    // ---- document-origin requirements first: merge duplicates described by several documents
    stats.merged_duplicates = dedupeDocumentRequirements(db, patientId, now);
    stats.split_rows = normalizeSplitRequirements(db, patientId, now);

    // ---- meals (anchors for medications)
    const mealIds = deriveMeals(db, patientId, upsert);
    // ---- medications
    deriveMedications(db, patientId, today, upsert, mealIds, warn);
    // ---- PT exercises
    deriveExercises(db, patientId, upsert, warn);
    // ---- appointments
    deriveAppointments(db, patientId, upsert, warn);
    // ---- caregiver breaks
    deriveBreaks(db, patientId, upsert);

    // ---- deactivate system requirements whose source no longer produces them
    for (const [key, row] of existing) {
      if (!desired.has(key) && row.active) {
        db.prepare("UPDATE care_requirements SET active = 0, updated_at = ? WHERE id = ?").run(now, row.id);
        stats.deactivated++;
      }
    }

    // ---- document-origin requirements: keep, fix inconsistent classifications
    for (const r of plainAll(db.prepare("SELECT * FROM care_requirements WHERE patient_id = ? AND derivation_key IS NULL AND active = 1").all(patientId))) {
      const req = requirementFromRow(r);
      const c = classifyRequirement(req);
      const changes = {};
      if (c.constraint_type !== r.constraint_type) changes.constraint_type = c.constraint_type;
      if (c.timing_status !== r.timing_status) changes.timing_status = c.timing_status;
      if (c.duration_minutes !== r.duration_minutes) changes.duration_minutes = c.duration_minutes;
      if (c.duration_source !== r.duration_source) changes.duration_source = c.duration_source;
      if (c.note && c.note !== r.classification_note) changes.classification_note = c.note;
      if (!CATEGORIES[r.category]) changes.category = "other";
      const keys = Object.keys(changes);
      if (keys.length) {
        db.prepare(`UPDATE care_requirements SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => changes[k]), now, r.id);
        stats.reclassified++;
      }
    }
  });
  return stats;
}

// ---------------------------------------------------------------- classification of document-origin requirements
/**
 * Rules (applied in order; only inconsistencies are changed):
 *  R1 recurrence.freq 'as_needed'                          -> as_needed
 *  R2 'hard' needs a documented time (fixed_time, allowed window, recurrence.times or an anchor);
 *     without one: clinical -> stays hard but timing_status 'not_documented' (no tasks, warning);
 *     non-clinical -> soft if a preferred window exists, else flexible
 *  R3 'soft' needs a preferred time (preferred window, fixed_time, times/windows); else flexible
 *  R4 'flexible' with a documented time (fixed time, preferred window, times) -> soft (the time is a preference)
 *  R5 missing duration -> category default, duration_source 'estimated'
 */
export function classifyRequirement(req) {
  const rec = req.recurrence || {};
  const hasTime = Boolean(req.fixed_time || req.allowed_window || rec.times?.length || (req.dependencies || []).some((d) => d.kind === "anchor"));
  const hasPreferred = Boolean(req.preferred_window || req.fixed_time || rec.times?.length || rec.windows?.length || rec.spread);
  const clinical = Boolean(CATEGORIES[req.category]?.clinical);
  let type = req.constraint_type;
  let timing = req.timing_status || "documented";
  let note = null;
  if (rec.freq === "as_needed") {
    if (type !== "as_needed") note = "R1: recurrence is as needed.";
    type = "as_needed";
    timing = "as_needed";
  } else if (type === "hard" && !hasTime) {
    if (clinical) {
      timing = "not_documented";
      note = "R2: marked hard but no documented time; no tasks are generated until timing is documented.";
    } else {
      type = hasPreferred ? "soft" : "flexible";
      note = `R2: no documented time, so treated as ${type}.`;
    }
  } else if (type === "soft" && !hasPreferred) {
    type = "flexible";
    note = "R3: no preferred time, so treated as flexible.";
  } else if (type === "flexible" && (req.fixed_time || req.preferred_window || rec.times?.length || rec.windows?.length)) {
    type = "soft";
    note = "R4: a time is documented, so it is treated as a preferred time.";
  }
  const duration = req.duration_minutes || defaultDuration(req.category);
  const durationSource = req.duration_minutes ? req.duration_source || "documented" : "estimated";
  return { constraint_type: type, timing_status: timing, note, duration_minutes: duration, duration_source: durationSource };
}

// ---------------------------------------------------------------- meals
const MEAL_PATTERNS = [
  ["breakfast", /\bbreakfast\b/],
  ["lunch", /\blunch\b/],
  ["dinner", /\b(dinner|supper)\b/],
  ["snack", /\bsnack\b/],
];

function mealSlotOf(p) {
  const s = normalizeText(`${p.item} ${p.details || ""}`);
  for (const [slot, re] of MEAL_PATTERNS) if (re.test(normalizeText(p.item)) || (!/\b(breakfast|lunch|dinner|supper|snack)\b/.test(normalizeText(p.item)) && re.test(s))) return slot;
  return null;
}

function documentedMinutes(text) {
  const m = /(\d{1,3})\s*(?:-|to)?\s*(?:\d{1,3})?\s*(?:min|mins|minutes)\b/i.exec(text || "");
  return m ? Number(m[1]) : null;
}

function deriveMeals(db, patientId, upsert) {
  const prefs = plainAll(
    db
      .prepare(
        `SELECT * FROM preferences WHERE patient_id = ? AND record_status IN ('active','needs_review')
         AND time_of_day IS NOT NULL ORDER BY updated_at DESC, id`,
      )
      .all(patientId),
  ).filter((p) => TIME_RE.test(p.time_of_day || ""));
  const docMeals = plainAll(db.prepare("SELECT * FROM care_requirements WHERE patient_id = ? AND derivation_key IS NULL AND active = 1 AND category = 'meal'").all(patientId));
  const ids = {};
  for (const r of docMeals) {
    const slot = ["breakfast", "lunch", "dinner", "snack"].includes(r.linked_id) ? r.linked_id : mealSlotOf({ item: r.title, details: r.description });
    if (slot && !ids[slot]) ids[slot] = r.id;
  }
  const bySlot = {};
  const snacks = [];
  for (const p of prefs) {
    const slot = mealSlotOf(p);
    if (!slot) continue;
    if (slot === "snack") snacks.push(p);
    else if (!bySlot[slot]) bySlot[slot] = p;
  }
  // Meals with no documented routine get a (clearly labeled) default time ONLY when a medication is
  // documented relative to that meal; otherwise no meal task is invented.
  const anchored = new Set(
    db
      .prepare(
        `SELECT DISTINCT s.meal_anchor AS a FROM medication_schedules s JOIN medications m ON m.id = s.medication_id
         WHERE s.patient_id = ? AND s.documented = 1 AND s.meal_anchor IS NOT NULL AND m.prn = 0
           AND m.record_status IN ('active','needs_review','conflict')`,
      )
      .all(patientId)
      .map((r) => r.a),
  );
  for (const slot of ["breakfast", "lunch", "dinner"]) {
    if (ids[slot]) continue; // ingestion already created a meal requirement for this slot
    const p = bySlot[slot];
    if (!p && !anchored.has(slot)) continue;
    const time = p ? p.time_of_day : DEFAULT_MEALS[slot].time;
    const documented = p ? documentedMinutes(p.details) : null;
    const duration = documented || DEFAULT_MEALS[slot].duration;
    ids[slot] = upsert(`meal:${slot}`, mealFields(slot, cap(slot), time, duration, documented ? "documented" : "estimated", p));
  }
  snacks.sort((a, b) => (a.time_of_day < b.time_of_day ? -1 : a.time_of_day > b.time_of_day ? 1 : String(a.id).localeCompare(String(b.id))));
  const usedSnackTimes = [];
  for (const p of snacks) {
    // Several documents often mention the same snack: one snack per time (within 15 minutes).
    if (usedSnackTimes.some((t) => Math.abs(toMinutes(t) - toMinutes(p.time_of_day)) <= 15)) continue;
    usedSnackTimes.push(p.time_of_day);
    const documented = documentedMinutes(p.details);
    const id = upsert(`meal:snack:${p.id}`, mealFields("snack", cap(p.item?.trim()) || "Snack", p.time_of_day, documented || 15, documented ? "documented" : "estimated", p));
    if (!ids.snack) ids.snack = id;
  }
  return ids;
}

function mealFields(slot, title, time, duration, durationSource, pref) {
  return {
    category: "meal",
    title,
    description: pref?.details || null,
    recurrence_json: toJson({ freq: "daily" }),
    duration_minutes: duration,
    duration_source: durationSource,
    preferred_window_json: toJson({ start: shift(time, -30), end: shift(time, duration + 30), target: time }),
    constraint_type: "soft",
    constraint_basis: pref
      ? `Routine preference: ${slot} around ${time}${pref.record_status === "needs_review" ? " (source not verified)" : ""}`
      : `Default ${slot} time ${time}: no meal routine is documented. Adjust it to the patient's routine.`,
    priority: 2,
    linked_table: "meal_slot",
    linked_id: slot,
    source_table: pref ? "preferences" : null,
    source_id: pref?.id ?? null,
    timing_status: pref ? "preference" : "default",
    warnings_json: pref ? null : toJson([{ code: "default_meal_time", message: `No ${slot} time is documented; ${time} is a default.` }]),
  };
}

function findBedtime(db, patientId) {
  const prefs = plainAll(
    db.prepare("SELECT * FROM preferences WHERE patient_id = ? AND record_status IN ('active','needs_review') AND time_of_day IS NOT NULL ORDER BY updated_at DESC, id").all(patientId),
  );
  return prefs.find((p) => TIME_RE.test(p.time_of_day || "") && (p.category === "sleep" || /\bbed\s?time\b|\bgoes to bed\b|\bto bed\b/i.test(`${p.item} ${p.details || ""}`)) && !mealSlotOf(p)) || null;
}

// ---------------------------------------------------------------- medications
function medLabel(med, s) {
  const dose = s?.dose_text || med.dose;
  return `${med.name}${med.strength && !String(med.name).includes(med.strength) ? ` ${med.strength}` : ""}${dose ? ` · ${dose}` : ""}`;
}

function blockedReasonFor(status, noun = "giving") {
  if (status === "conflict") return `Clarify before ${noun}: sources disagree about this record (open discrepancy).`;
  if (status === "needs_review") return `Clarify before ${noun}: this record could not be verified against its source document.`;
  return null;
}

function deriveMedications(db, patientId, today, upsert, mealIds, warn) {
  const meds = plainAll(db.prepare("SELECT * FROM medications WHERE patient_id = ? ORDER BY name, id").all(patientId));
  const bedtime = findBedtime(db, patientId);
  for (const med of meds) {
    if (["superseded", "inactive"].includes(med.record_status)) continue;
    const until = minDate(med.end_date, med.discontinued_date ? addDays(med.discontinued_date, -1) : null);
    const ended = Boolean(until && until < today);
    const blocked = blockedReasonFor(med.record_status);
    const base = {
      category: "medication",
      priority: 1,
      requires_attention: 1,
      can_reschedule: 0,
      can_skip: 0,
      linked_table: "medications",
      linked_id: med.id,
      blocked_reason: blocked,
      active: ended ? 0 : 1,
      duration_minutes: 5,
      duration_source: "estimated",
    };
    if (med.prn) {
      upsert(`med:${med.id}:prn`, {
        ...base,
        title: `${medLabel(med)} (as needed)`,
        description: med.sig || med.frequency_text,
        recurrence_json: toJson({ freq: "as_needed", start: med.start_date, until }),
        constraint_type: "as_needed",
        constraint_basis: `Documented as needed${med.prn_indication ? ` for ${med.prn_indication}` : ""}. Never scheduled.`,
        instructions: joinLines(
          med.prn_indication && `For: ${med.prn_indication}`,
          med.prn_min_interval_hours && `Documented minimum interval: ${med.prn_min_interval_hours} h`,
          med.prn_max_doses_per_day && `Documented maximum: ${med.prn_max_doses_per_day} doses per day`,
          med.food_instructions,
          med.special_instructions,
        ),
        source_table: "medications",
        source_id: med.id,
        timing_status: "as_needed",
      });
      continue;
    }
    const scheds = plainAll(db.prepare("SELECT * FROM medication_schedules WHERE medication_id = ? AND patient_id = ? ORDER BY COALESCE(time_of_day, ''), COALESCE(meal_anchor, ''), id").all(med.id, patientId));
    const timed = scheds.filter((s) => s.documented && ((s.time_of_day && TIME_RE.test(s.time_of_day)) || s.meal_anchor));
    const untimed = (reason) => {
      const message = `${med.name}: ${reason} No reminder is scheduled. Confirm the timing with the prescriber or pharmacist.`;
      warn({ code: "timing_not_documented", medication_id: med.id, message });
      upsert(`med:${med.id}:untimed`, {
        ...base,
        title: medLabel(med),
        description: med.sig || med.frequency_text,
        recurrence_json: toJson({ freq: "daily", start: med.start_date, until }),
        constraint_type: "hard",
        constraint_basis: "Timing not documented",
        instructions: joinLines(med.food_instructions, med.special_instructions),
        source_table: "medications",
        source_id: med.id,
        timing_status: "not_documented",
        warnings_json: toJson([{ code: "timing_not_documented", message }]),
      });
    };
    if (!timed.length) {
      untimed("timing not documented.");
      continue;
    }
    for (const s of timed) {
      const days = s.days_of_week_json ? JSON.parse(s.days_of_week_json) : null;
      const recurrence = { freq: "daily", ...(Array.isArray(days) && days.length ? { days } : {}), start: maxDate(med.start_date, s.start_date), until: minDate(until, s.end_date) };
      const text = `${med.sig || ""} ${med.food_instructions || ""} ${s.notes || ""}`;
      const fields = {
        ...base,
        title: medLabel(med, s),
        description: med.sig || med.frequency_text,
        recurrence_json: toJson(recurrence),
        constraint_type: "hard",
        instructions: joinLines(med.food_instructions, med.special_instructions, s.notes),
        source_table: "medication_schedules",
        source_id: s.id,
        timing_status: "documented",
        active: ended || (recurrence.until && recurrence.until < today) ? 0 : 1,
      };
      const anchor = s.meal_anchor;
      if (s.time_of_day && TIME_RE.test(s.time_of_day)) {
        fields.fixed_time = s.time_of_day;
        fields.constraint_basis = `Documented time ${s.time_of_day}${anchor ? `, ${relationText(anchor, s.anchor_offset_minutes, text)}` : ""}`;
        if (anchor && mealIds[anchor]) fields.dependencies_json = toJson([dependency(anchor, mealIds[anchor], s.anchor_offset_minutes, text)]);
        upsert(`medsched:${s.id}`, fields);
        continue;
      }
      if (anchor === "bedtime") {
        if (!bedtime) {
          upsert(`medsched:${s.id}`, { ...fields, timing_status: "not_documented", constraint_basis: "Documented at bedtime, but no bedtime is documented", warnings_json: toJson([{ code: "timing_not_documented", message: `${med.name} is documented "at bedtime" but no bedtime is documented. No reminder is scheduled.` }]) });
          warn({ code: "timing_not_documented", medication_id: med.id, message: `${med.name}: documented at bedtime, but no bedtime is documented.` });
          continue;
        }
        const offset = s.anchor_offset_minutes || 0;
        fields.fixed_time = shift(bedtime.time_of_day, offset);
        fields.constraint_basis = `Documented ${relationText("bedtime", offset, text)}; bedtime ${bedtime.time_of_day} is documented in routine preferences`;
        upsert(`medsched:${s.id}`, fields);
        continue;
      }
      if (!mealIds[anchor]) {
        upsert(`medsched:${s.id}`, { ...fields, timing_status: "not_documented", constraint_basis: `Documented ${relationText(anchor, s.anchor_offset_minutes, text)}, but no ${anchor} is scheduled`, warnings_json: toJson([{ code: "timing_not_documented", message: `${med.name} is documented with ${anchor}, but no ${anchor} time is documented. No reminder is scheduled.` }]) });
        continue;
      }
      const dep = dependency(anchor, mealIds[anchor], s.anchor_offset_minutes, text);
      fields.dependencies_json = toJson([dep]);
      fields.constraint_basis = `Documented ${dep.basis}`;
      upsert(`medsched:${s.id}`, fields);
    }
  }
}

/** Build an anchor dependency from documented fields (offset) or the documented sig wording. */
export function dependency(anchor, requirementId, offset, text = "") {
  const t = normalizeText(text);
  let mode;
  let off = offset ?? null;
  if (off !== null && off !== 0) mode = "offset";
  else {
    const before = new RegExp(`(\\d{1,3})\\s*(?:min|mins|minutes)\\s*before\\s*(?:${anchor}|meals?|eating|food)`).exec(t);
    if (off === null && before) {
      mode = "offset";
      off = -Number(before[1]);
    } else if (off === null && new RegExp(`before\\s*(?:${anchor}|meals?|eating|food)`).test(t)) mode = "before";
    else if (off === null && new RegExp(`after\\s*(?:${anchor}|meals?|eating|food)`).test(t)) mode = "after";
    else mode = "within";
  }
  return { kind: "anchor", requirement_id: requirementId, anchor, mode, offset_minutes: off ?? 0, tolerance_minutes: 5, basis: relationText(anchor, off, text, mode) };
}

function relationText(anchor, offset, text = "", mode = null) {
  if (offset) return offset < 0 ? `${-offset} min before ${anchor}` : `${offset} min after ${anchor}`;
  const t = normalizeText(text);
  if (mode === "before" || (!mode && new RegExp(`before\\s*${anchor}`).test(t))) return `before ${anchor}`;
  if (mode === "after" || (!mode && new RegExp(`after\\s*${anchor}`).test(t))) return `after ${anchor}`;
  return anchor === "bedtime" ? "at bedtime" : `with ${anchor}`;
}

// ---------------------------------------------------------------- PT exercises
const DAY_SPREAD = { 1: [1], 2: [1, 4], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6] };
const PART_OF_DAY = [
  ["morning", { start: "07:00", end: "12:00", target: "09:30" }],
  ["afternoon", { start: "12:00", end: "17:00", target: "14:30" }],
  ["evening", { start: "17:00", end: "21:00", target: "18:30" }],
  ["bedtime", { start: "20:00", end: "22:30", target: "20:45" }],
];

function clockTimes(text) {
  const out = [];
  const s = String(text || "");
  for (const m of s.matchAll(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)/gi)) {
    let h = Number(m[1]) % 12;
    if (/p/i.test(m[3])) h += 12;
    out.push(`${String(h).padStart(2, "0")}:${m[2] || "00"}`);
  }
  for (const m of s.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b(?!\s*(a\.?m|p\.?m))/gi)) out.push(`${m[1]}:${m[2]}`);
  return [...new Set(out)].sort();
}

function deriveExercises(db, patientId, upsert, warn) {
  const plans = new Map(plainAll(db.prepare("SELECT * FROM pt_plans WHERE patient_id = ?").all(patientId)).map((p) => [p.id, p]));
  const exs = plainAll(db.prepare("SELECT * FROM pt_exercises WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict') ORDER BY name, id").all(patientId));
  // Records with the same name (ignoring a parenthetical, e.g. "Heel prop" / "Heel prop (knee
  // straightening stretch)") are one exercise described by two documents: keep the most complete one.
  const completeness = (e) => (e.times_per_day ? 4 : 0) + (e.duration_minutes ? 2 : 0) + (e.instructions ? 1 : 0);
  exs.sort((a, b) => normTitle(a.name).localeCompare(normTitle(b.name)) || completeness(b) - completeness(a) || String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
  const seenNames = new Map();
  const sessionable = [];
  const followOn = [];
  for (const ex of exs) {
    const nk = normTitle(ex.name);
    if (seenNames.has(nk)) {
      warn({ code: "possible_duplicate_exercise", exercise_id: ex.id, message: `"${ex.name}" looks like the same exercise as "${seenNames.get(nk)}"; it is scheduled once. Check the PT plan if they differ.` });
      continue;
    }
    seenNames.set(nk, ex.name);
    const plan = ex.plan_id ? plans.get(ex.plan_id) : null;
    if (plan && ["inactive", "superseded"].includes(plan.record_status)) continue;
    const documentedDuration = ex.duration_minutes || null;
    const duration = documentedDuration || estimateExerciseDuration(ex);
    const n = ex.times_per_day || null;
    const days = ex.days_per_week && ex.days_per_week < 7 ? DAY_SPREAD[ex.days_per_week] : null;
    const dosage = [ex.sets && `${ex.sets} sets`, ex.reps && `${ex.reps} reps`, ex.hold_seconds && `hold ${ex.hold_seconds} s`].filter(Boolean).join(", ");
    const fields = {
      category: "therapy",
      title: ex.name,
      description: joinLines(ex.description, dosage),
      duration_minutes: duration,
      duration_source: documentedDuration ? "documented" : "estimated",
      priority: 2,
      requires_attention: /\bindependent(ly)?\b/i.test(ex.assistance || "") ? 0 : 1,
      can_reschedule: 1,
      can_skip: 1,
      instructions: joinLines(ex.instructions, ex.assistance && `Assistance: ${ex.assistance}`, ex.equipment && `Equipment: ${ex.equipment}`, ex.precautions && `Precautions: ${ex.precautions}`),
      linked_table: "pt_exercises",
      linked_id: ex.id,
      source_table: "pt_exercises",
      source_id: ex.id,
      blocked_reason: ex.record_status === "conflict" ? "Clarify before doing: the exercise instructions conflict between sources (open discrepancy)." : null,
      warnings_json:
        ex.record_status === "needs_review"
          ? toJson([{ code: "source_not_verified", message: `The source for ${ex.name} could not be verified. Check the PT plan.` }])
          : null,
    };
    const daysNote = days ? `; ${ex.days_per_week} days/week (specific days not documented, spread evenly)` : "";
    const text = `${ex.instructions || ""} ${ex.description || ""}`;
    // Icing / cold packs documented "after each session" are a follow-on step of every session.
    if (/\b(ic(e|ing)|cold pack)\b/i.test(ex.name) && (!n || /\bafter\b/i.test(text))) {
      followOn.push({ ex, fields });
      continue;
    }
    if (!n) {
      warn({ code: "frequency_not_documented", exercise_id: ex.id, message: `${ex.name}: how often to do it is not documented. Not scheduled.` });
      upsert(`ex:${ex.id}`, { ...fields, recurrence_json: toJson({ freq: "daily", start: plan?.start_date, until: plan?.end_date }), constraint_type: "flexible", constraint_basis: "Frequency not documented", timing_status: "not_documented" });
      continue;
    }
    const rec = { freq: days ? "weekly" : "daily", ...(days ? { days } : {}), times_per_day: n, start: plan?.start_date ?? null, until: plan?.end_date ?? null };
    const times = clockTimes(ex.instructions);
    const words = PART_OF_DAY.filter(([w]) => new RegExp(`\\b${w}s?\\b`, "i").test(ex.instructions || ""));
    if (times.length === n || ex.record_status === "conflict") {
      // Documented clock times (hard) and disputed exercises stay separate tasks.
      if (times.length === n) upsert(`ex:${ex.id}`, { ...fields, recurrence_json: toJson({ ...rec, times }), constraint_type: "hard", constraint_basis: `Documented times ${times.join(", ")}${daysNote}`, timing_status: "documented" });
      else upsert(`ex:${ex.id}`, { ...fields, recurrence_json: toJson({ ...rec, spread: "duty_day" }), constraint_type: "soft", constraint_basis: `Documented ${n}x/day${daysNote}`, timing_status: "derived" });
      continue;
    }
    sessionable.push({ ex, n, words: words.length === n ? words.map(([w]) => w) : null, duration, documented: Boolean(documentedDuration), days, plan, fields, dosage });
  }
  const sessions = buildExerciseSessions(sessionable, followOn);
  for (const sess of sessions) {
    const id = upsert(sess.key, sess.fields);
    for (const exId of sess.exerciseIds)
      db.prepare("INSERT OR IGNORE INTO fact_sources(fact_table, fact_id, citation_id) SELECT 'care_requirements', ?, citation_id FROM fact_sources WHERE fact_table = 'pt_exercises' AND fact_id = ?").run(id, exId);
  }
  if (!sessions.length)
    for (const { ex, fields } of followOn)
      upsert(`ex:${ex.id}`, { ...fields, recurrence_json: toJson({ freq: "daily" }), constraint_type: "flexible", constraint_basis: "Follow-on step; no exercise session is scheduled", timing_status: "not_documented" });
}

const SESSION_CAP = 60;
const ORDINAL = ["first", "second", "third", "fourth", "fifth", "sixth"];

/**
 * Group exercises into home exercise sessions: one task per session instead of one per exercise.
 * Sessions = the documented parts of the day ("morning", "afternoon", "bedtime") when exercises name
 * them, else max(times_per_day) sessions spread across 07:00-21:00. An exercise done n times a day
 * joins n sessions spread evenly (e.g. 2 of 3: first and last). Duration = sum of the exercise
 * durations (capped at 60 min); follow-on steps (icing after each session) are listed last.
 */
export function buildExerciseSessions(items, followOn = []) {
  if (!items.length) return [];
  const N = Math.max(...items.map((i) => i.n));
  const labelled = items.some((i) => i.words);
  let slots;
  if (labelled) {
    const used = new Set(items.flatMap((i) => i.words || []));
    for (const [w] of PART_OF_DAY) if (used.size < N && !used.has(w)) used.add(w);
    slots = PART_OF_DAY.filter(([w]) => used.has(w)).map(([w, win]) => ({ key: w, label: w, window: win }));
  } else {
    slots = spreadAcrossDay([420, 1260], N, 20).map(([a, b, t], k) => ({ key: String(k + 1), label: ORDINAL[k] || `#${k + 1}`, window: { start: fromMinutes(a), end: fromMinutes(b), target: fromMinutes(t) } }));
  }
  const M = slots.length;
  const spreadPick = (n) => (n >= M ? slots.map((_, k) => k) : [...new Set(Array.from({ length: n }, (_, i) => Math.min(M - 1, Math.round(((i + 0.5) * M) / n - 0.5))))]);
  const members = slots.map(() => []);
  for (const it of items) {
    const idx = it.words ? it.words.map((w) => slots.findIndex((s) => s.key === w)).filter((k) => k >= 0) : spreadPick(it.n);
    for (const k of idx) members[k].push(it);
  }
  const out = [];
  slots.forEach((slot, k) => {
    const ms = members[k].sort((a, b) => a.ex.name.localeCompare(b.ex.name));
    if (!ms.length) return;
    const total = ms.reduce((sum, m) => sum + m.duration, 0);
    const allDays = ms.every((m) => m.days) ? [...new Set(ms.flatMap((m) => m.days))].sort() : null;
    const starts = ms.map((m) => m.plan?.start_date).filter(Boolean).sort();
    const ends = ms.map((m) => m.plan?.end_date);
    const lines = ms.map((m) => `- ${m.ex.name}${m.dosage ? `: ${m.dosage}` : ""} (${m.documented ? "" : "about "}${m.duration} min)`);
    const follow = followOn.map((f) => `Then: ${f.ex.name}${f.ex.instructions ? `. ${f.ex.instructions}` : ""}`);
    const review = ms.filter((m) => m.ex.record_status === "needs_review").map((m) => ({ code: "source_not_verified", message: `The source for ${m.ex.name} could not be verified. Check the PT plan.` }));
    out.push({
      key: `exsession:${slot.key}`,
      exerciseIds: [...ms.map((m) => m.ex.id), ...followOn.map((f) => f.ex.id)],
      fields: {
        category: "therapy",
        title: `Home exercise session (${slot.label})`,
        description: joinLines(`${ms.length} exercise${ms.length === 1 ? "" : "s"}:`, ...lines, ...follow),
        instructions: joinLines(...ms.map((m) => m.fields.instructions && `${m.ex.name}: ${m.fields.instructions}`), ...followOn.map((f) => f.fields.instructions && `${f.ex.name}: ${f.fields.instructions}`)),
        duration_minutes: Math.min(SESSION_CAP, Math.max(5, total)),
        duration_source: ms.every((m) => m.documented) && total <= SESSION_CAP ? "documented" : "estimated",
        priority: 2,
        requires_attention: ms.some((m) => m.fields.requires_attention) ? 1 : 0,
        can_reschedule: 1,
        can_skip: 1,
        linked_table: "pt_exercises",
        linked_id: ms[0].ex.id,
        source_table: "pt_exercises",
        source_id: ms[0].ex.id,
        recurrence_json: toJson({ freq: allDays ? "weekly" : "daily", ...(allDays ? { days: allDays } : {}), start: starts[0] ?? null, until: ends.some((e) => !e) ? null : ends.sort().at(-1), exercise_ids: ms.map((m) => m.ex.id) }),
        preferred_window_json: toJson(slot.window),
        constraint_type: "soft",
        constraint_basis: labelled
          ? `Documented ${slot.label} exercise session`
          : `Exercises documented up to ${N}x/day; session times not documented, so sessions are spread across the day`,
        timing_status: labelled ? "documented" : "derived",
        warnings_json: review.length ? toJson(review) : null,
      },
    });
  });
  return out;
}

// ---------------------------------------------------------------- appointments
const FASTING_RE = /\b(fast(ing)?|nothing to eat|no food|do not eat|don'?t eat|npo|empty stomach|nothing by mouth)\b/i;
const MED_PREP_RE = /\b(medications?|medicines?|meds|pills?|doses?|insulin|metformin|glipizide|aspirin|hold|withhold|skip|do not take|don'?t take|bring)\b/i;

/** What an appointment's documented prep text affects (for warnings only; nothing is moved). */
export function prepEffects(prep) {
  if (!prep) return [];
  const out = [];
  if (FASTING_RE.test(prep)) out.push("meals");
  if (MED_PREP_RE.test(prep)) out.push("medications");
  return out;
}

function deriveAppointments(db, patientId, upsert, warn) {
  const appts = plainAll(db.prepare("SELECT * FROM appointments WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict') ORDER BY starts_at, id").all(patientId));
  for (const a of appts) {
    const startsAt = a.starts_at ? String(a.starts_at).slice(0, 16) : null;
    const base = {
      category: "appointment",
      title: a.title,
      description: joinLines([a.kind, a.provider_name].filter(Boolean).join(" · "), a.location),
      priority: 1,
      requires_attention: 1,
      can_reschedule: 0,
      can_skip: 0,
      instructions: joinLines(a.prep_instructions && `Prep: ${a.prep_instructions}`, a.transport && `Transport: ${a.transport}`, a.location && `Location: ${a.location}`, a.notes),
      linked_table: "appointments",
      linked_id: a.id,
      source_table: "appointments",
      source_id: a.id,
      blocked_reason: a.record_status === "conflict" ? "Clarify before going: sources disagree about this appointment (open discrepancy)." : null,
    };
    if (!startsAt || !LOCAL_RE.test(startsAt)) {
      warn({ code: "timing_not_documented", appointment_id: a.id, message: `${a.title}: the date/time is not documented.` });
      upsert(`appt:${a.id}`, { ...base, recurrence_json: toJson({ freq: "once", date: null }), constraint_type: "hard", constraint_basis: "Appointment time not documented", timing_status: "not_documented" });
      continue;
    }
    const effects = prepEffects(a.prep_instructions);
    upsert(`appt:${a.id}`, {
      ...base,
      recurrence_json: toJson({ freq: "once", date: startsAt.slice(0, 10) }),
      duration_minutes: a.duration_minutes || 60,
      duration_source: a.duration_minutes ? "documented" : "estimated",
      fixed_time: startsAt.slice(11, 16),
      constraint_type: "hard",
      constraint_basis: `Documented appointment ${startsAt.replace("T", " ")}`,
      timing_status: "documented",
      warnings_json: effects.length
        ? toJson([{ code: "appointment_prep", affects: effects, message: `Documented prep: "${a.prep_instructions}". Check ${effects.join(" and ")} that day against it; the schedule is not changed automatically.` }])
        : null,
    });
  }
}

// ---------------------------------------------------------------- caregiver breaks
function deriveBreaks(db, patientId, upsert) {
  const rows = plainAll(
    db
      .prepare(
        `SELECT * FROM caregiver_availability WHERE kind = 'break' AND (patient_id = ? OR (patient_id IS NULL AND caregiver_id IN (SELECT caregiver_id FROM caregiver_patients WHERE patient_id = ?)))
         ORDER BY caregiver_id, start_time, id`,
      )
      .all(patientId, patientId),
  );
  for (const r of rows) {
    if (!TIME_RE.test(r.start_time) || !TIME_RE.test(r.end_time)) continue;
    const hard = isServiceAgreement(r);
    const [s, e] = intervalOn("2000-01-03", r.start_time, r.end_time);
    const duration = e - s;
    const rec = r.date ? { freq: "once", date: r.date } : r.day_of_week !== null && r.day_of_week !== undefined ? { freq: "weekly", days: [r.day_of_week] } : { freq: "daily" };
    upsert(`break:${r.id}`, {
      category: "break",
      title: "Caregiver break",
      description: r.notes || null,
      recurrence_json: toJson(rec),
      duration_minutes: duration,
      duration_source: "documented",
      fixed_time: hard ? r.start_time : null,
      preferred_window_json: hard ? null : toJson({ start: shift(r.start_time, -60), end: shift(r.end_time, 60), target: r.start_time }),
      constraint_type: hard ? "hard" : "soft",
      constraint_basis: hard ? `Break ${r.start_time}-${r.end_time} documented in the service agreement` : `Break ${r.start_time}-${r.end_time} from your availability`,
      priority: 2,
      requires_attention: 0,
      can_reschedule: hard ? 0 : 1,
      can_skip: 1,
      linked_table: "caregiver_availability",
      linked_id: r.id,
      source_table: "caregiver_availability",
      source_id: r.id,
      caregiver_id: r.caregiver_id,
      timing_status: hard ? "documented" : "preference",
    });
  }
}

// ---------------------------------------------------------------- document-origin duplicates
/** Title used to recognise the same item across documents: lowercase, no parenthetical, no punctuation. */
export function normTitle(title) {
  return normalizeText(title)
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function recurrenceSignature(rec) {
  return JSON.stringify([rec?.freq || "daily", [...(rec?.days || [])].sort(), rec?.date || null]);
}
function timeSignature(req) {
  return req.fixed_time || req.preferred_window?.start || req.allowed_window?.start || (req.recurrence?.times || []).join(",") || "";
}
const wordPrefix = (a, b) => b === a || b.startsWith(`${a} `);

/**
 * Several documents often describe the same recurring item (e.g. a medication-organizer reminder in
 * the plan of care, the assignment sheet and the care plan). Two active document-origin requirements
 * are duplicates when they have the same category and recurrence (freq, days, date) and
 *   D1 the same normalized title and the same time, or
 *   D2 one normalized title is a word-prefix of the other and the times match or one has no time.
 * The most specific one is kept (hard > soft > flexible > as needed, then has a time, then more text,
 * then the oldest); the others are deactivated with a classification_note and their citations are
 * linked to the kept requirement. Returns the number merged.
 */
export function dedupeDocumentRequirements(db, patientId, now = nowIso()) {
  const rank = { hard: 3, soft: 2, flexible: 1, as_needed: 0 };
  const rows = plainAll(db.prepare("SELECT * FROM care_requirements WHERE patient_id = ? AND derivation_key IS NULL AND active = 1 ORDER BY created_at, id").all(patientId)).map((r) => {
    const req = requirementFromRow(r);
    const time = timeSignature(req);
    return { r, title: normTitle(r.title), rec: recurrenceSignature(req.recurrence), time, score: (rank[r.constraint_type] ?? 0) * 1000 + (time ? 100 : 0) + Math.min(99, Math.floor(`${r.description || ""}${r.instructions || ""}`.length / 10)) };
  });
  rows.sort((a, b) => b.score - a.score || String(a.r.created_at).localeCompare(String(b.r.created_at)) || String(a.r.id).localeCompare(String(b.r.id)));
  const kept = [];
  let merged = 0;
  for (const x of rows) {
    const same = kept.find(
      (k) =>
        k.r.category === x.r.category &&
        k.rec === x.rec &&
        ((k.title === x.title && k.time === x.time) || ((wordPrefix(k.title, x.title) || wordPrefix(x.title, k.title)) && (k.time === x.time || !k.time || !x.time))),
    );
    if (!same) {
      kept.push(x);
      continue;
    }
    db.prepare("UPDATE care_requirements SET active = 0, classification_note = ?, updated_at = ? WHERE id = ?").run(`Duplicate of "${same.r.title}" (${same.r.id}) described in another document; merged.`, now, x.r.id);
    db.prepare("INSERT OR IGNORE INTO fact_sources(fact_table, fact_id, citation_id) SELECT 'care_requirements', ?, citation_id FROM fact_sources WHERE fact_table = 'care_requirements' AND fact_id = ?").run(same.r.id, x.r.id);
    merged++;
  }
  return merged;
}

/**
 * R6: ingestion sometimes writes one row per documented time but keeps times_per_day = N on each
 * (e.g. "Dressing assistance" at 07:30 and at 20:15, each with times_per_day 2). When N rows with the
 * same category, title and recurrence each carry one distinct time and times_per_day = N, each row
 * is one occurrence per day.
 */
export function normalizeSplitRequirements(db, patientId, now = nowIso()) {
  const rows = plainAll(db.prepare("SELECT * FROM care_requirements WHERE patient_id = ? AND derivation_key IS NULL AND active = 1").all(patientId)).map((r) => ({ r, req: requirementFromRow(r) }));
  const groups = new Map();
  for (const x of rows) {
    const n = x.req.recurrence?.times_per_day || 1;
    if (n < 2 || x.req.recurrence?.times?.length || !timeSignature(x.req)) continue;
    const k = `${x.r.category}|${normTitle(x.r.title)}|${recurrenceSignature(x.req.recurrence)}|${n}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  let changed = 0;
  for (const g of groups.values()) {
    const n = g[0].req.recurrence.times_per_day;
    if (g.length !== n || new Set(g.map((x) => timeSignature(x.req))).size !== n) continue;
    for (const x of g) {
      db.prepare("UPDATE care_requirements SET recurrence_json = ?, classification_note = ?, updated_at = ? WHERE id = ?").run(
        toJson({ ...x.req.recurrence, times_per_day: 1 }),
        `R6: one of ${n} rows, one per documented time (${timeSignature(x.req)}).`,
        now,
        x.r.id,
      );
      changed++;
    }
  }
  return changed;
}
