// "Has Mom approved art?", "Is the park still happening?": answered from the live calendar and the
// change proposals (approved, waiting, declined, withdrawn, expired), never from notes. The same
// status list is added to get_schedule so the model sees it too.
import { parseJson, normalizeText, addDays, localNow, clockOffsetMs } from "../lib/util.js";
import { taskCites } from "./task-sources.js";
import { clock } from "../scheduling/delay.js";

// Decisions are stored in real time; show them on the app clock (the sample clock in a demo).
const decidedClock = (iso) => clock(localNow(process.env.DEFAULT_TIMEZONE || "America/New_York", new Date(Date.parse(iso) + clockOffsetMs())).local);
const esc = (s) => String(s ?? "").replace(/[*_`[\]]/g, (c) => `\\${c}`);
const PARENT = "(?:mom|mum|mommy|dad|daddy|the parents?|a parent|her parents|his parents|michelle|john|anjali|vikram)";
export const PLAN_STATUS_RE = new RegExp(
  [
    `\\b(?:has|have|did|was|is)\\s+${PARENT}\\b[^?]{0,60}?\\b(?:approv\\w*|say yes|said yes|ok(?:ay)?(?:ed)?|agree\\w*|decide\\w*|sign\\w* off|reply|replied|answer\\w*)\\b`,
    `\\bwhat (?:did|has) ${PARENT}\\s+(?:decide|say|said|choose|chose|pick|picked)\\b`,
    `\\bis (?:the |his |her |our )?[a-z][\\w ]{0,40}? still (?:on|happening|going ahead|planned|scheduled)\\b`,
    `\\b(?:was|is|has) (?:it|that|the (?:change|swap)(?: to [a-z][\\w ]{0,38})?|the art|art) (?:been )?(?:approved|okayed|accepted)\\b`,
  ].join("|"),
  "i",
);

/** Who a member is to the child ("Mom"), else their first name. */
function memberLabel(db, patientId, caregiverId) {
  if (!caregiverId) return null;
  const r = db.prepare("SELECT c.name, cp.relationship, cp.role FROM caregivers c LEFT JOIN caregiver_patients cp ON cp.caregiver_id = c.id AND cp.patient_id = ? WHERE c.id = ?").get(patientId, caregiverId);
  return r ? r.relationship || String(r.name ?? "").split(/\s+/)[0] || null : null;
}
const parentLabel = (db, patientId) => db.prepare("SELECT relationship FROM caregiver_patients WHERE patient_id = ? AND role = 'parent' AND relationship IS NOT NULL ORDER BY created_at LIMIT 1").get(patientId)?.relationship || "a parent";

/** Proposals touching these dates, newest first, with plain status and who decided. */
export function proposalStatuses(db, patientId, { from, to }) {
  const rows = db.prepare("SELECT * FROM schedule_proposals WHERE patient_id = ? ORDER BY created_at DESC LIMIT 40").all(patientId);
  const out = [];
  for (const p of rows) {
    const ops = parseJson(p.operations_json, []);
    const v = parseJson(p.validation_json, {}) || {};
    const taskIds = ops.map((o) => o.task_id).filter(Boolean);
    const tasks = taskIds.length ? db.prepare(`SELECT id, title, start_at, status FROM tasks WHERE id IN (${taskIds.map(() => "?").join(",")})`).all(...taskIds) : [];
    const created = ops.filter((o) => o.op === "create");
    const when = [...created.map((o) => o.start_at), ...tasks.map((t) => t.start_at)].filter(Boolean);
    if (when.length && !when.some((w) => w.slice(0, 10) >= from && w.slice(0, 10) <= to)) continue;
    const decidedBy = p.status === "applied" ? v.applied_by_id : p.status === "rejected" ? v.rejected_by_id : null;
    out.push({
      id: p.id,
      status: p.status === "rejected" && v.rejected_by_id && v.rejected_by_id === p.caregiver_id ? "withdrawn" : p.status,
      summary: (v.op_results || []).filter((r) => r.ok).map((r) => r.summary),
      adds: created.map((o) => ({ title: o.title, start_at: o.start_at })),
      replaces: ops.filter((o) => o.op === "cancel" || o.op === "skip").map((o) => tasks.find((t) => t.id === o.task_id)).filter(Boolean).map((t) => ({ id: t.id, title: t.title, start_at: t.start_at, status: t.status })),
      moves: ops.filter((o) => o.op === "move").map((o) => ({ task: tasks.find((t) => t.id === o.task_id)?.title ?? null, to: o.start_at })),
      created_at: p.created_at,
      decided_at: p.decided_at,
      suggested_by: memberLabel(db, patientId, p.caregiver_id),
      decided_by: decidedBy ? memberLabel(db, patientId, decidedBy) : null,
    });
  }
  return out;
}

const SKIP = new Set("has have did was is the his her mom mum mommy dad daddy parent parents michelle john anjali vikram approve approved approving say said yes ok okay okayed agree agreed decide decided sign signed off still on happening going ahead planned scheduled what it that change changed plan calendar schedule swap been to reply replied answer answered choose chose pick picked a an for about right".split(" "));
const words = (s) => normalizeText(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !SKIP.has(w));
const SYN = { park: ["park"], art: ["art"], outing: ["park", "library", "walk"], swap: [] };
function mentions(subject, title) {
  const t = new Set(words(title));
  return subject.some((w) => t.has(w) || (SYN[w] ?? []).some((s) => t.has(s)) || [...t].some((x) => x.length >= 4 && (x.startsWith(w) || w.startsWith(x))));
}

/** The rules answer for a plan-status question. */
export function planStatusAnswer({ db, patientId, now, text }) {
  const day = now.date;
  // Prefer the actual question over background like “she called back” (which could match a pharmacy call).
  const question = text.split(/[.!?]+/).map(s => s.trim()).filter(Boolean).at(-1);
  const subject = words(question || text);
  const proposals = proposalStatuses(db, patientId, { from: addDays(day, -1), to: addDays(day, 1) });
  const parent = parentLabel(db, patientId);
  const touches = (p) => !subject.length || [...p.adds.map((a) => a.title), ...p.replaces.map((r) => r.title), ...p.moves.map((m) => m.task ?? "")].some((title) => mentions(subject, title));
  const p = proposals.find(touches);
  const tasks = db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND start_at LIKE ? ORDER BY start_at").all(patientId, `${day}%`);
  const task = subject.length ? tasks.find((t) => mentions(subject, t.title) && t.status === "scheduled") ?? tasks.find((t) => mentions(subject, t.title)) : null;
  const SRC = "_(Today's calendar and the change history)_";
  let lead;
  if (p) {
    const add = p.adds[0];
    const old = p.replaces[0];
    const swap = add && old ? `${esc(add.title)} instead of ${esc(old.title)}` : esc(p.summary.join("; ") || "the change");
    const at = (iso) => (iso ? clock(iso) : "");
    if (p.status === "applied")
      lead = `Yes. ${esc(p.decided_by ?? parent)} approved ${swap}${p.decided_at ? ` at ${decidedClock(p.decided_at)}` : ""}. On the calendar: ${add ? `${at(add.start_at)} ${esc(add.title)}` : "the change is in place"}.`;
    else if (p.status === "pending") lead = `Not yet. ${swap} is waiting for ${esc(parent)}.${old ? ` ${esc(old.title)} is still on the calendar at ${at(old.start_at)}.` : ""}`;
    else if (p.status === "withdrawn") lead = `That suggestion (${swap}) was withdrawn, so nothing changed.${old ? ` ${esc(old.title)} stays at ${at(old.start_at)}.` : ""}`;
    else if (p.status === "rejected") lead = `${esc(p.decided_by ?? parent)} said no to ${add ? esc(add.title) : "that change"}.${old ? ` ${esc(old.title)} stays at ${at(old.start_at)}.` : ""}`;
    else lead = `That suggestion (${swap}) expired because the plan changed, so nothing was changed.${old ? ` ${esc(old.title)} is at ${at(old.start_at)}.` : ""}`;
  } else if (task) {
    lead =
      task.status === "scheduled"
        ? `There's no change waiting or approved for ${esc(task.title)}. It's on the calendar at ${clock(task.start_at)}.`
        : `${esc(task.title)} is no longer happening today (${esc(task.status_reason || task.status)}).`;
  } else lead = subject.length ? `I don't see that on today's calendar or in any change waiting for approval.` : `There's no change waiting for ${esc(parent)} or decided today.`;
  if (p?.status === "applied" && p.decided_by && /\b(?:mom|mum|dad)\b/i.test(text) &&
      !/\b(?:mom|mum|mother|dad|father)\b/i.test(p.decided_by)) {
    const item = p.adds[0]?.title ?? "the change";
    lead = esc(p.decided_by) + " confirmed " + esc(item) + ". I don’t see a separate parent approval.";
  }
  // "Is the park still happening?" after the swap: say what replaced it.
  if (p?.status === "applied" && p.adds.length && p.replaces.some((r) => mentions(subject, r.title)) && !p.adds.some((a) => mentions(subject, a.title)))
    lead = `No. ${esc(p.replaces[0].title)} was replaced by ${esc(p.adds[0]?.title ?? "another plan")} when ${esc(p.decided_by ?? parent)} approved the change. On the calendar: ${p.adds[0] ? `${clock(p.adds[0].start_at)} ${esc(p.adds[0].title)}` : "the new plan"}.`;
  return { answer: `${lead} ${SRC}`, brief: { lead: `${lead} ${SRC}`, lines: [], rest: "" }, citations: task && !p ? taskCites({db, patientId}, task) : [] };
}
