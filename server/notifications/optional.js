// Optional cross-workstream modules (scheduling, care) are imported dynamically so this
// workstream keeps working, with deterministic fallbacks, when they are missing or broken.
import { plain, plainAll } from "../db/connection.js";
import { addDays, addMinutesLocal } from "../lib/util.js";

const cache = new Map();
const warned = new Set();

/** Import a module under server/ (e.g. 'scheduling/index.js'); null if it is missing or fails to load. */
export async function optionalImport(rel) {
  if (cache.has(rel)) return cache.get(rel);
  let mod = null;
  try {
    mod = await import(new URL(`../${rel}`, import.meta.url).href);
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND" && !warned.has(rel)) {
      warned.add(rel);
      console.warn(`[platform] optional module ${rel} failed to load: ${e?.message}`);
    }
    mod = null;
  }
  // Only cache successes so a module added later (dev server with --watch) is picked up.
  if (mod) cache.set(rel, mod);
  return mod;
}

/** "Metformin 500 mg" without repeating a strength the name already contains. */
export function medLabel(name, strength) {
  const n = String(name ?? "").trim();
  const st = String(strength ?? "").trim();
  if (!st) return n;
  const norm = (x) => x.toLowerCase().replace(/\s+/g, "");
  return norm(n).includes(norm(st)) ? n : `${n} ${st}`;
}

// ---------------------------------------------------------------- overdue tasks
const TASK_COLS = `id, patient_id, caregiver_id, category, title, start_at, duration_minutes, constraint_type, priority, status,
  linked_table, linked_id, requires_attention, version, earliest_start, latest_end`;

/**
 * Overdue tasks: no status recorded past the deadline or start + grace. Uses the scheduling
 * workstream's findOverdueTasks when available; otherwise a deterministic local query.
 * Limit to recent deadlines or starts so old history does not flood reminders.
 * @returns {Promise<{tasks:object[], source:'scheduling'|'fallback'}>}
 */
export async function overdueTasks({ db, patientId, nowLocal, graceMinutes = 30, lookbackHours = 12 }) {
  const since = addMinutesLocal(nowLocal, -lookbackHours * 60);
  const reminder = db.prepare("SELECT 1 FROM medication_events WHERE patient_id = ? AND medication_id = ? AND scheduled_for = ? AND status = 'reminder_given'");
  const annotate = t => t.category === "medication" && reminder.get(patientId, t.linked_id, t.start_at) ? { ...t, reminder_only: true } : t;
  const sched = await optionalImport("scheduling/index.js");
  if (typeof sched?.findOverdueTasks === "function") {
    try {
      const list = await sched.findOverdueTasks({ db, patientId, nowLocal, graceMinutes, lookbackHours });
      if (Array.isArray(list)) {
        // Merge the stored row so callers always see caregiver_id, linked_* and status.
        const row = db.prepare(`SELECT ${TASK_COLS} FROM tasks WHERE id = ? AND patient_id = ?`);
        return {
          source: "scheduling",
          tasks: list
            .map((t) => ({ ...(t.id ? plain(row.get(t.id, patientId)) : {}), ...t }))
            .filter((t) => t.patient_id === undefined || t.patient_id === patientId)
            .filter((t) => ((t.status ?? "scheduled") === "scheduled" || t.auto_missed) && (t.deadline_at ?? t.start_at) >= since).map(annotate),
        };
      }
    } catch (e) {
      console.warn(`[platform] findOverdueTasks failed, using fallback: ${e?.message}`);
    }
  }
  const model = await optionalImport("scheduling/model.js");
  const cutoff = addMinutesLocal(nowLocal, -graceMinutes);
  const tasks = plainAll(
    db
      .prepare(
        `SELECT ${TASK_COLS} FROM tasks WHERE patient_id = ? AND (status = 'scheduled' OR (status = 'missed' AND auto_missed_for = start_at)) AND constraint_type != 'as_needed'
         AND start_at < ? AND (start_at >= ? OR latest_end >= ?) ORDER BY start_at`,
      )
      .all(patientId, nowLocal, since, since),
  ).map(t => ({ ...t, deadline_at: model?.flexibleDeadline?.(t) ?? null }))
    .filter(t => t.deadline_at ? t.deadline_at >= since && t.deadline_at < nowLocal : t.start_at >= since && t.start_at < cutoff);
  return { source: "fallback", tasks: tasks.map(annotate) };
}

// ---------------------------------------------------------------- refills
/**
 * Medications whose recorded supply runs out within `withinDays`. Prefers the care workstream's
 * calculation (server/care/medications.js) when it exposes one; otherwise computes it from
 * documented schedules and the latest recorded count. Missing data means "unknown", never "fine".
 * @returns {Promise<{items:{medication_id:string,name:string,days_left:number,run_out_date:string,refills_remaining:number|null}[], unknown:string[], source:string}>}
 */
export async function refillsDue({ db, patientId, today, withinDays = 7 }) {
  const care = await optionalImport("care/medications.js");
  // Care workstream: refillPredictions(db, patientId, { today }) -> [{ medication_id, name, days_remaining,
  // estimated_run_out_date, refills_remaining, status, prn, days_at_documented_max_use }]
  if (typeof care?.refillPredictions === "function") {
    try {
      const list = await care.refillPredictions(db, patientId, { today });
      if (Array.isArray(list)) {
        const items = [];
        const unknown = [];
        for (const r of list) {
          const days = typeof r.days_remaining === "number" ? r.days_remaining : r.prn && r.status === "reorder_soon" && typeof r.days_at_documented_max_use === "number" ? r.days_at_documented_max_use : null;
          if (days == null) {
            if (!r.prn && r.status === "unknown") unknown.push(r.name);
            continue;
          }
          if (days > withinDays) continue;
          items.push({
            medication_id: r.medication_id,
            name: r.name ?? "Medication",
            days_left: Math.max(0, Math.floor(days)),
            run_out_date: r.estimated_run_out_date ?? addDays(today, Math.max(0, Math.floor(days))),
            refills_remaining: r.refills_remaining ?? null,
            prn: Boolean(r.prn),
          });
        }
        return { items, unknown, source: "care:refillPredictions" };
      }
    } catch (e) {
      console.warn(`[platform] care.refillPredictions failed, using fallback: ${e?.message}`);
    }
  }
  return refillsFallback({ db, patientId, today, withinDays });
}

function refillsFallback({ db, patientId, today, withinDays }) {
  const meds = plainAll(
    db
      .prepare(
        `SELECT id, name, strength, quantity_on_hand, units_per_dose, refills_remaining FROM medications
         WHERE patient_id = ? AND record_status = 'active' AND discontinued_date IS NULL AND prn = 0 AND (end_date IS NULL OR end_date >= ?)`,
      )
      .all(patientId, today),
  );
  const items = [];
  const unknown = [];
  for (const m of meds) {
    const schedules = plainAll(db.prepare("SELECT days_of_week_json FROM medication_schedules WHERE medication_id = ? AND documented = 1 AND (end_date IS NULL OR end_date >= ?)").all(m.id, today));
    let latest = db.prepare("SELECT count FROM medication_inventory_counts WHERE medication_id = ? ORDER BY counted_at DESC LIMIT 1").get(m.id);
    const qty = m.quantity_on_hand ?? latest?.count ?? null;
    if (qty == null || !m.units_per_dose || schedules.length === 0) {
      unknown.push(m.name);
      continue;
    }
    // Doses per day from documented schedules; weekly schedules count proportionally.
    let perWeek = 0;
    for (const s of schedules) {
      let days = null;
      try {
        days = s.days_of_week_json ? JSON.parse(s.days_of_week_json) : null;
      } catch {
        days = null;
      }
      perWeek += Array.isArray(days) ? days.length : 7;
    }
    const unitsPerDay = (m.units_per_dose * perWeek) / 7;
    if (unitsPerDay <= 0) {
      unknown.push(m.name);
      continue;
    }
    const daysLeft = Math.floor(qty / unitsPerDay);
    if (daysLeft <= withinDays) {
      items.push({ medication_id: m.id, name: medLabel(m.name, m.strength), days_left: daysLeft, run_out_date: addDays(today, daysLeft), refills_remaining: m.refills_remaining });
    }
  }
  return { items, unknown, source: "fallback" };
}
