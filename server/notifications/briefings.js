// Morning briefing and end-of-day summary.
//
// The content is built deterministically from the schedule and records (buildMorningData /
// buildEveningData -> renderMarkdown). If a model is available and the caregiver allows it, the
// 'monitor' agent rephrases that markdown more concisely; the result is accepted only if it
// introduces no times that were not in the deterministic version, otherwise the template is kept.
// Briefings are operational summaries, not clinical logs. Stored once per patient/caregiver/kind/day.
import { plain, plainAll } from "../db/connection.js";
import { newId, addDays, dayOfWeek, localNow, parseJson, toJson, badRequest } from "../lib/util.js";
import { formatTime } from "./index.js";
import { refillsDue, medLabel } from "./optional.js";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (d) => `${WEEKDAYS[dayOfWeek(d)]}, ${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const shortDate = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3)} ${Number(d.slice(8, 10))}`;
const t = (local) => formatTime(String(local ?? "").slice(11, 16)) ?? "";
const nameOf = (p) => p.preferred_name || p.first_name || p.display_name;

export const FOOTER = "_Operational summary generated from the schedule and records. Not a clinical record._";

function tasksOn(db, patientId, date, caregiverId) {
  return plainAll(
    db
      .prepare(
        `SELECT t.id, t.category, t.title, t.start_at, t.duration_minutes, t.status, t.constraint_type, t.linked_table, t.linked_id, t.caregiver_id
         FROM tasks t WHERE t.patient_id = ? AND t.start_at >= ? AND t.start_at < ? AND t.status != 'cancelled'
         AND (t.caregiver_id IS NULL OR t.caregiver_id = ?) ORDER BY t.start_at, t.priority`,
      )
      .all(patientId, `${date}T00:00`, `${addDays(date, 1)}T00:00`, caregiverId),
  );
}

function medicationFor(db, id) {
  return plain(db.prepare("SELECT id, name, strength, dose, food_instructions, record_status FROM medications WHERE id = ?").get(id));
}

function appointmentsBetween(db, patientId, start, end) {
  return plainAll(
    db
      .prepare(
        `SELECT id, title, kind, provider_name, location, starts_at, duration_minutes, transport, record_status FROM appointments
         WHERE patient_id = ? AND starts_at >= ? AND starts_at < ? AND record_status NOT IN ('superseded','inactive') ORDER BY starts_at`,
      )
      .all(patientId, `${start}T00:00`, `${end}T00:00`),
  );
}

function mealsOn(db, patientId, date) {
  return plainAll(
    db
      .prepare(
        `SELECT i.meal, i.title FROM meal_plan_items i JOIN meal_plans m ON m.id = i.meal_plan_id
         WHERE i.patient_id = ? AND i.date = ? AND m.status != 'archived'
         ORDER BY CASE i.meal WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1 WHEN 'snack' THEN 2 ELSE 3 END`,
      )
      .all(patientId, date),
  );
}

function openDiscrepancies(db, patientId) {
  return plainAll(
    db
      .prepare(
        `SELECT id, entity_type, entity_key, field, description, severity FROM discrepancies WHERE patient_id = ? AND status = 'open'
         ORDER BY CASE severity WHEN 'safety_critical' THEN 0 WHEN 'important' THEN 1 ELSE 2 END, created_at`,
      )
      .all(patientId),
  );
}

/** Group a day's medication tasks by medication (times as documented in the schedule). */
function medicationRequirements(db, dayTasks) {
  const byMed = new Map();
  for (const task of dayTasks.filter((x) => x.category === "medication")) {
    const key = task.linked_table === "medications" && task.linked_id ? task.linked_id : `title:${task.title}`;
    if (!byMed.has(key)) {
      const med = task.linked_table === "medications" && task.linked_id ? medicationFor(db, task.linked_id) : null;
      byMed.set(key, {
        medication_id: med?.id ?? null,
        name: med ? medLabel(med.name, med.strength) : task.title,
        dose: med?.dose ?? null,
        food_instructions: med?.food_instructions ?? null,
        disputed: med?.record_status === "conflict",
        times: [],
      });
    }
    byMed.get(key).times.push(task.start_at.slice(11, 16));
  }
  return [...byMed.values()];
}

/** Deterministic data for the morning briefing. */
export async function buildMorningData(db, { patient, caregiverId, date }) {
  const dayTasks = tasksOn(db, patient.id, date, caregiverId);
  const outstanding = plainAll(
    db
      .prepare(
        `SELECT id, category, title, start_at FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND constraint_type != 'as_needed'
         AND start_at >= ? AND start_at < ? AND (caregiver_id IS NULL OR caregiver_id = ?) ORDER BY start_at`,
      )
      .all(patient.id, `${addDays(date, -2)}T00:00`, `${date}T00:00`, caregiverId),
  );
  const refills = await refillsDue({ db, patientId: patient.id, today: date, withinDays: 10 });
  return {
    kind: "morning",
    date,
    patient: { id: patient.id, name: nameOf(patient) },
    counts: {
      tasks: dayTasks.length,
      by_category: dayTasks.reduce((acc, x) => ((acc[x.category] = (acc[x.category] ?? 0) + 1), acc), {}),
    },
    appointments_today: appointmentsBetween(db, patient.id, date, addDays(date, 1)),
    appointments_upcoming: appointmentsBetween(db, patient.id, addDays(date, 1), addDays(date, 8)),
    medications: medicationRequirements(db, dayTasks),
    therapy: dayTasks.filter((x) => x.category === "therapy").map(pickTask),
    meals: mealsOn(db, patient.id, date),
    schedule: dayTasks.map(pickTask),
    outstanding: outstanding.map(pickTask),
    discrepancies: openDiscrepancies(db, patient.id),
    refills: refills.items,
    refills_unknown: refills.unknown,
  };
}

/** Deterministic data for the end-of-day summary. `nowLocal` splits "still open" from "later tonight". */
export async function buildEveningData(db, { patient, caregiverId, date, nowLocal }) {
  const dayTasks = tasksOn(db, patient.id, date, caregiverId);
  const cut = nowLocal && nowLocal.slice(0, 10) === date ? nowLocal : `${date}T23:59`;
  const medEvents = plainAll(
    db
      .prepare(
        `SELECT e.medication_id, e.task_id, e.scheduled_for, e.status, m.name, m.strength FROM medication_events e
         JOIN medications m ON m.id = e.medication_id WHERE e.patient_id = ? AND substr(e.scheduled_for, 1, 10) = ?
         AND e.status IN ('missed','refused','unavailable','held') ORDER BY e.scheduled_for`,
      )
      .all(patient.id, date),
  );
  const missedTaskIds = new Set();
  const missed = [];
  for (const x of dayTasks.filter((x) => ["missed", "skipped"].includes(x.status))) {
    missedTaskIds.add(x.id);
    missed.push({ ...pickTask(x), label: x.status });
  }
  for (const e of medEvents) {
    if (e.task_id && missedTaskIds.has(e.task_id)) continue;
    missed.push({ id: e.task_id, category: "medication", title: medLabel(e.name, e.strength), start_at: String(e.scheduled_for).slice(0, 16), label: e.status });
  }
  const tomorrow = addDays(date, 1);
  const tomorrowTasks = tasksOn(db, patient.id, tomorrow, caregiverId);
  const refills = await refillsDue({ db, patientId: patient.id, today: date, withinDays: 7 });
  return {
    kind: "evening",
    date,
    patient: { id: patient.id, name: nameOf(patient) },
    counts: { tasks: dayTasks.length, completed: dayTasks.filter((x) => x.status === "completed").length },
    completed: dayTasks.filter((x) => x.status === "completed").map(pickTask),
    missed,
    outstanding: dayTasks.filter((x) => x.status === "scheduled" && x.start_at <= cut && x.constraint_type !== "as_needed").map(pickTask),
    later_tonight: dayTasks.filter((x) => x.status === "scheduled" && x.start_at > cut).map(pickTask),
    upcoming_appointments: appointmentsBetween(db, patient.id, tomorrow, addDays(date, 8)),
    refills: refills.items,
    discrepancies: openDiscrepancies(db, patient.id),
    tomorrow: {
      date: tomorrow,
      tasks: tomorrowTasks.length,
      first_tasks: tomorrowTasks.filter((x) => x.constraint_type === "hard" || x.category === "appointment").slice(0, 8).map(pickTask),
      appointments: appointmentsBetween(db, patient.id, tomorrow, addDays(tomorrow, 1)),
      meals: mealsOn(db, patient.id, tomorrow),
    },
  };
}

const pickTask = (x) => ({ id: x.id, category: x.category, title: x.title, start_at: x.start_at, status: x.status });

// ---------------------------------------------------------------- markdown (deterministic template)
const apptLine = (a, withDate = false) =>
  `- ${withDate ? `${shortDate(a.starts_at.slice(0, 10))}, ` : ""}${t(a.starts_at)}: ${a.title}${a.provider_name ? ` with ${a.provider_name}` : ""}${a.location ? ` at ${a.location}` : ""}${a.transport ? ` (transport: ${a.transport})` : ""}${a.record_status === "conflict" ? " **(disputed between sources; confirm before relying on it)**" : ""}`;
const taskLine = (x) => `- ${t(x.start_at)}: ${x.title}`;
/** Task lines with identical time + title collapsed ("8:00 AM: Fluids (×3)"), capped at `max`. */
function taskLines(list, max = 40, more = "in the schedule") {
  const groups = [];
  for (const x of list) {
    const last = groups.at(-1);
    if (last && last.start_at === x.start_at && last.title === x.title) last.n++;
    else groups.push({ start_at: x.start_at, title: x.title, n: 1 });
  }
  const lines = groups.slice(0, max).map((g) => `${taskLine(g)}${g.n > 1 ? ` (×${g.n})` : ""}`);
  if (groups.length > max) lines.push(`- …and ${groups.length - max} more ${more}`);
  return lines;
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function categorySummary(byCat) {
  const order = ["medication", "therapy", "appointment", "meal", "personal_care", "monitoring", "household", "errand", "recreation", "companionship", "break", "other"];
  return order
    .filter((c) => byCat[c])
    .map((c) => `${byCat[c]} ${c.replace("_", " ")}`)
    .join(", ");
}

export function renderMarkdown(d) {
  const L = [];
  if (d.kind === "morning") {
    L.push(`## Morning briefing for ${d.patient.name}: ${longDate(d.date)}`);
    L.push("");
    L.push(d.counts.tasks ? `**Today at a glance:** ${plural(d.counts.tasks, "task")} (${categorySummary(d.counts.by_category)}).` : "**Today at a glance:** no tasks are scheduled for today yet.");
    const urgent = d.discrepancies.filter((x) => x.severity === "safety_critical");
    if (urgent.length) L.push(`**Needs clarification first:** ${plural(urgent.length, "safety-critical discrepancy", "safety-critical discrepancies")} (see below).`);
    if (d.appointments_today.length) section(L, "Appointments today", d.appointments_today.map((a) => apptLine(a)));
    if (d.medications.length)
      section(
        L,
        "Medications today (as scheduled from documented instructions)",
        d.medications.map(
          (m) =>
            `- ${m.times.map((x) => formatTime(x)).join(", ")}: ${m.name}${m.dose ? `, ${m.dose}` : ""}${m.food_instructions ? ` (documented: ${m.food_instructions})` : ""}${m.disputed ? " **(disputed between sources; do not act until clarified)**" : ""}`,
        ),
      );
    if (d.therapy.length) section(L, "Physical therapy", taskLines(d.therapy));
    if (d.meals.length) section(L, "Planned meals", d.meals.map((m) => `- ${m.meal[0].toUpperCase()}${m.meal.slice(1)}: ${m.title}`));
    const other = d.schedule.filter((x) => !["medication", "therapy", "appointment", "meal"].includes(x.category));
    if (other.length) section(L, "Other responsibilities today", taskLines(other, 25));
    if (d.outstanding.length)
      section(L, "Still open from the last two days (outcome unconfirmed)", d.outstanding.slice(0, 15).map((x) => `- ${shortDate(x.start_at.slice(0, 10))}, ${t(x.start_at)}: ${x.title}`));
    if (d.discrepancies.length)
      section(
        L,
        "Unresolved discrepancies",
        d.discrepancies.map((x) => `- ${x.severity === "safety_critical" ? "**Safety-critical:** " : x.severity === "important" ? "Important: " : ""}${x.description}`).concat(["- Clarify these with the prescriber, pharmacist or care manager. The app does not resolve them."]),
      );
    if (d.refills.length) section(L, "Refills coming up", d.refills.map(refillLine));
    if (d.appointments_upcoming.length) section(L, "Later this week", d.appointments_upcoming.map((a) => apptLine(a, true)));
  } else {
    L.push(`## End-of-day summary for ${d.patient.name}: ${longDate(d.date)}`);
    L.push("");
    L.push(d.counts.tasks ? `**Completed:** ${d.counts.completed} of ${plural(d.counts.tasks, "task")}.` : "**No tasks were scheduled today.**");
    if (d.completed.length) section(L, "Completed", taskLines(d.completed, 30, "completed"));
    if (d.missed.length) section(L, "Missed, refused or skipped (as recorded)", d.missed.map((x) => `- ${t(x.start_at)}: ${x.title} (${x.label})`));
    if (d.outstanding.length)
      section(L, "Still open (outcome unconfirmed)", taskLines(d.outstanding, 30, "still open").concat(["- Check what happened. A reminder alone does not confirm intake. For questions about a missed dose, contact the prescriber or pharmacist."]));
    if (d.later_tonight.length) section(L, "Later tonight", taskLines(d.later_tonight, 20, "later tonight"));
    if (d.upcoming_appointments.length) section(L, "Upcoming appointments", d.upcoming_appointments.map((a) => apptLine(a, true)));
    if (d.refills.length) section(L, "Refills coming up", d.refills.map(refillLine));
    if (d.discrepancies.length) section(L, "Still needs clarification", [`- ${plural(d.discrepancies.length, "open discrepancy", "open discrepancies")} (${d.discrepancies.filter((x) => x.severity === "safety_critical").length} safety-critical).`]);
    const tm = d.tomorrow;
    const tl = [`- ${tm.tasks ? plural(tm.tasks, "task") : "No tasks"} scheduled.`];
    for (const a of tm.appointments) tl.push(apptLine(a));
    tl.push(...taskLines(tm.first_tasks.filter((x) => x.category !== "appointment"), 8, "tomorrow"));
    for (const m of tm.meals) tl.push(`- ${m.meal[0].toUpperCase()}${m.meal.slice(1)}: ${m.title}`);
    section(L, `Tomorrow (${longDate(tm.date)})`, tl);
  }
  L.push("");
  L.push(FOOTER);
  return L.join("\n");
}

const refillLine = (r) =>
  `- ${r.name}: about ${plural(r.days_left, "day")} of supply left by the recorded count (around ${shortDate(r.run_out_date)})${r.refills_remaining === 0 ? "; no refills remaining on record, contact the prescriber" : ""}.`;

function section(L, title, lines) {
  L.push("");
  L.push(`### ${title}`);
  L.push(...lines);
}

// ---------------------------------------------------------------- optional model phrasing
const TIME_RE = /\b\d{1,2}:\d{2}(?:\s?[AP]M)?\b/gi;
const normTime = (s) => s.replace(/\s/g, "").toUpperCase();

/** Accept model phrasing only if every time it mentions appears in the deterministic text. */
export function phrasingIsFaithful(template, phrased) {
  if (!phrased || phrased.length < 40 || phrased.length > template.length * 1.5 + 400) return false;
  const allowed = new Set((template.match(TIME_RE) ?? []).map(normTime));
  return (phrased.match(TIME_RE) ?? []).every((x) => allowed.has(normTime(x)));
}

async function phrase(template, kind) {
  const { llmAvailable, generateText, llmMode } = await import("../llm/provider.js");
  if (!llmAvailable()) return null;
  const { AGENTS } = await import("../llm/agents.js");
  try {
    const text = await generateText({
      system: `${AGENTS.monitor.system}\n\nRewrite the ${kind === "morning" ? "morning briefing" : "end-of-day summary"} you are given so a busy caregiver can read it in under a minute. Use only facts in it. Keep every time, name, medication, dose and number exactly as written. Keep any "disputed" or "needs clarification" warnings. Do not add advice, interpretations or new items. Output markdown with short sections and bullets, and keep the final italic line unchanged.`,
      user: template,
      maxTokens: 2000,
    });
    const out = String(text ?? "").trim();
    return phrasingIsFaithful(template, out) ? { text: out.includes(FOOTER) ? out : `${out}\n\n${FOOTER}`, by: `model:${llmMode()}` } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- generate + store
/**
 * Generate (or return the stored) briefing for one patient/caregiver/day.
 * @param {object} p
 * @param {'morning'|'evening'} p.kind
 * @param {string} [p.date]         'YYYY-MM-DD' in the patient's timezone (default today)
 * @param {Date} [p.now]
 * @param {boolean} [p.refresh]     regenerate even if one exists
 * @param {boolean} [p.useModel]    allow model phrasing (default: true when a model is configured)
 */
export async function generateBriefing({ db, caregiverId, patientId, kind, date = null, now = new Date(), refresh = false, useModel = true }) {
  if (!["morning", "evening"].includes(kind)) throw badRequest("kind must be morning or evening");
  const patient = plain(db.prepare("SELECT * FROM patients WHERE id = ?").get(patientId));
  if (!patient) throw badRequest("Unknown patient");
  const local = localNow(patient.timezone || "America/New_York", now);
  const forDate = date ?? local.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(forDate)) throw badRequest("date must be YYYY-MM-DD");
  const existing = plain(db.prepare("SELECT * FROM briefings WHERE patient_id = ? AND caregiver_id = ? AND kind = ? AND for_date = ?").get(patientId, caregiverId, kind, forDate));
  if (existing && !refresh) return shapeBriefing(existing, false);

  const data = kind === "morning" ? await buildMorningData(db, { patient, caregiverId, date: forDate }) : await buildEveningData(db, { patient, caregiverId, date: forDate, nowLocal: local.local });
  const template = renderMarkdown(data);
  const phrased = useModel ? await phrase(template, kind) : null;
  const content = phrased?.text ?? template;
  const generatedBy = phrased?.by ?? "template";
  db.prepare(
    `INSERT INTO briefings(id, patient_id, caregiver_id, kind, for_date, content_md, data_json, generated_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(patient_id, caregiver_id, kind, for_date) DO UPDATE SET content_md = excluded.content_md, data_json = excluded.data_json,
       generated_by = excluded.generated_by, created_at = excluded.created_at`,
  ).run(newId(), patientId, caregiverId, kind, forDate, content, toJson({ ...data, template_md: template }), generatedBy, now.toISOString());
  const row = plain(db.prepare("SELECT * FROM briefings WHERE patient_id = ? AND caregiver_id = ? AND kind = ? AND for_date = ?").get(patientId, caregiverId, kind, forDate));
  return shapeBriefing(row, true);
}

function shapeBriefing(b, fresh) {
  const data = parseJson(b.data_json, null);
  return {
    id: b.id,
    kind: b.kind,
    for_date: b.for_date,
    content_md: b.content_md,
    generated_by: b.generated_by,
    uses_template: b.generated_by === "template",
    created_at: b.created_at,
    fresh,
    summary: data ? { tasks: data.counts?.tasks ?? null, completed: data.counts?.completed ?? null, discrepancies: data.discrepancies?.length ?? 0 } : null,
  };
}

export function listBriefings(db, { caregiverId, patientId, kind = null, limit = 14 }) {
  return plainAll(
    db
      .prepare(`SELECT * FROM briefings WHERE caregiver_id = ? AND patient_id = ? ${kind ? "AND kind = ?" : ""} ORDER BY for_date DESC, kind DESC LIMIT ?`)
      .all(...[caregiverId, patientId, ...(kind ? [kind] : []), Math.min(limit, 60)]),
  ).map((b) => shapeBriefing(b, false));
}
