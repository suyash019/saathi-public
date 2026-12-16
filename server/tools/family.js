// Family handover: "Adapt" when an outing falls through.
//
//   find_alternatives   read-only. For a cancelled or uncovered calendar item (or an explicit window),
//                       feasible things to do instead that respect the person's documented access needs:
//                       options with the checks each passed, venues excluded with plain reasons,
//                       unknowns, MBTA accessibility status, and the profile's own advice for offering a
//                       choice. Home and "rest" are always offered.
//   choose_alternative  turns the chosen option into a schedule proposal (replace the item at the same
//                       time). Only the caregiver can confirm a delegated routine replacement after checking coverage. Other changes require parent review.
//
// Needs come from approved records (preferences, safety precautions, functional status, documented
// care requirements), never from model input. The home address never leaves the server: it is reduced
// to the nearest public landmark id, and the only outbound request is MBTA's fixed system-wide feed.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { plain, plainAll } from "../db/connection.js";
import { badRequest, notFound, parseJson, addMinutesLocal } from "../lib/util.js";
import { applyProposal, routineAllowed } from "../scheduling/operations.js";
import { can } from "../family/permissions.js";
import { transaction } from "../db/connection.js";
import { proposeChanges } from "../scheduling/index.js";
import { findAlternatives, landmarkForZip, LANDMARKS, LANDMARK_IDS, toMin, toHHMM, say } from "../care/alternatives.js";
import { loadFeed, feedStatus, stationStatus } from "../integrations/mbta.js";

const AGENTS = ["assistant", "scheduling"];
const SETTLE_MINUTES = 5; // home a few minutes before the next fixed commitment
// Approving a minute or two after choosing is normal; the plan just has to still be doable.
const APPROVAL_GRACE_MINUTES = 5;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24 h)");
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const taskRef = z
  .string()
  .min(1)
  .max(80)
  .describe("The calendar item that fell through: its task id, or its source key such as task.park_ruth.");

// ---------------------------------------------------------------- needs from approved records
const STEP_FREE = /\b(wheel\s?chair|walker|step[- ]free|no stairs|can'?t (?:do|manage) stairs|mobility device|ramp)\b/i;
const NOISE = /\b(noise|noisy|loud|hand dryers?|blender|crowds?|crowded)\b/i;

function approvedNeeds(db, patientId) {
  const prefs = plainAll(db.prepare("SELECT id, category, item, details FROM preferences WHERE patient_id = ? AND record_status = 'active' ORDER BY created_at").all(patientId));
  const safety = plainAll(db.prepare("SELECT id, precaution AS item, details FROM safety_precautions WHERE patient_id = ? AND record_status = 'active'").all(patientId));
  const functional = plainAll(db.prepare("SELECT id, item, details FROM functional_status WHERE patient_id = ? AND record_status = 'active' AND domain = 'mobility'").all(patientId));
  const reqs = plainAll(db.prepare("SELECT id, title, description, instructions FROM care_requirements WHERE patient_id = ? AND active = 1 AND origin IN ('document','manual')").all(patientId));
  const textOf = (r) => [r.item, r.details, r.description, r.description === r.instructions ? null : r.instructions].filter(Boolean).join(" ");
  const quote = (text) => text.split(/(?<=[.!?])\s+/).find((s) => STEP_FREE.test(s))?.trim() || text.trim();
  const stepBasis = [
    ...functional.map((r) => ({ table: "functional_status", id: r.id })),
    ...safety.map((r) => ({ table: "safety_precautions", id: r.id, r })),
    ...prefs.map((r) => ({ table: "preferences", id: r.id, r })),
    ...reqs.map((r) => ({ table: "care_requirements", id: r.id, r })),
  ]
    .map((b) => ({ ...b, text: textOf(b.r ?? functional.find((f) => f.id === b.id)) }))
    .filter((b) => STEP_FREE.test(b.text))
    .map((b) => ({ table: b.table, id: b.id, quote: quote(b.text) }));
  const noisy = prefs.filter((p) => ["distress", "sensory", "dislike"].includes(p.category) && NOISE.test(textOf(p)));
  const triggers = noisy.flatMap((p) => {
    const head = p.item.split(/\s+(?:upsets?|bothers?|scares?|overwhelms?)\b/i)[0];
    return head === p.item ? [p.item.replace(/\.$/, "")] : head.split(/,\s*|\s+and\s+/).map((s) => s.trim()).filter(Boolean);
  });
  const comfort = prefs.filter((p) => p.category === "comfort").map((p) => p.item);
  const communication = prefs.filter((p) => p.category === "communication");
  const rest = prefs.map((p) => p.item.split(/(?<=[.!?])\s+/).find((s) => /\brest\b/i.test(s))).find(Boolean) ?? null;
  const likes = prefs.filter((p) => /^(like|likes|interest|hobby|activity|preference)$/.test(p.category)).map((p) => p.item);
  return {
    stepFree: { required: stepBasis.length > 0, basis: stepBasis.slice(0, 3) },
    quiet: { preferred: noisy.length > 0, basis: noisy.map((p) => ({ table: "preferences", id: p.id, quote: p.item })) },
    noiseTriggers: triggers,
    comfort,
    likes,
    rest,
    communication,
  };
}

/** The profile's own advice for offering a choice, quoted; plus a short line for the child view. */
function choicePrompt(communication) {
  const lines = communication.map((p) => p.item);
  const hold = lines.map((l) => l.match(/hold them up so (\w+) can point/i)).find(Boolean);
  const wait = lines.map((l) => l.match(/wait (?:about |around )?(\d+) seconds/i)).find(Boolean);
  const parts = [];
  if (hold) parts.push(`Hold them up so ${hold[1]} can point`);
  if (wait) parts.push(`wait about ${wait[1]} seconds`);
  return {
    short: parts.length ? `${parts.join("; ")}.` : "Offer the choices the way the family describes in the profile.",
    from_profile: communication.map((p) => ({ id: p.id, quote: p.item })),
  };
}

// ---------------------------------------------------------------- the item that fell through
function resolveTask(db, patientId, ref, date) {
  let task = plain(db.prepare("SELECT * FROM tasks WHERE id = ? AND patient_id = ?").get(ref, patientId));
  if (!task && /^[a-z]+\.[a-z0-9_]+(?:#\d\d:\d\d)?$/.test(ref)) {
    const ids = db
      .prepare("SELECT fact_table, fact_id FROM fact_identity WHERE patient_id = ? AND (fact_key = ? OR fact_key LIKE ?)")
      .all(patientId, ref, `${ref}#%`)
      .map((r) => ({ ...r }));
    for (const f of ids) {
      const day = date ? `${date}%` : "%";
      const q =
        f.fact_table === "care_requirements"
          ? db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND requirement_id = ? AND start_at LIKE ? ORDER BY start_at LIMIT 1").get(patientId, f.fact_id, day)
          : db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND linked_table = ? AND linked_id = ? AND start_at LIKE ? ORDER BY start_at LIMIT 1").get(patientId, f.fact_table, f.fact_id, day);
      if (q) {
        task = plain(q);
        break;
      }
    }
  }
  if (!task) throw notFound("That calendar item isn't in this person's schedule.");
  if (["medication", "therapy", "appointment", "monitoring"].includes(task.category))
    throw badRequest(`"${task.title}" is a clinical or documented-time item. Alternatives are only for outings and activities; talk to the family or care team about it.`);
  return task;
}

/** Fixed commitments after the window start: meals, medication, appointments and hard times. */
function nextCommitments(db, patientId, date, fromLocal, skipId) {
  const rows = plainAll(
    db
      .prepare(
        "SELECT id, title, category, start_at, constraint_type FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND start_at > ? AND start_at < ? AND id != ? AND (constraint_type = 'hard' OR category IN ('meal','medication','appointment','therapy')) ORDER BY start_at",
      )
      .all(patientId, fromLocal, `${date}T23:59`, skipId ?? ""),
  );
  if (!rows.length) return [];
  return rows.filter((r) => r.start_at === rows[0].start_at).map((r) => ({ id: r.id, title: r.title, category: r.category, start_at: r.start_at, fixed: r.constraint_type === "hard" }));
}

function planWindow(input, ctx) {
  const { db, patient } = ctx;
  const now = ctx.now();
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const task = input.task_id ? resolveTask(db, patient.id, input.task_id, input.date) : null;
  const date = task ? task.start_at.slice(0, 10) : input.date || now.date;
  let startLocal = task ? task.start_at : input.start ? `${date}T${input.start}` : null;
  if (!startLocal) throw badRequest("Give the calendar item that fell through (task_id), or a start time.");
  if (date === now.date && now.local > startLocal) startLocal = now.local;
  const commitments = nextCommitments(db, patient.id, date, startLocal, task?.id);
  let homeBy = commitments.length ? toMin(commitments[0].start_at.slice(11)) - SETTLE_MINUTES : null;
  if (input.home_by) homeBy = homeBy === null ? toMin(input.home_by) : Math.min(homeBy, toMin(input.home_by));
  if (homeBy === null && task) homeBy = toMin(addMinutesLocal(task.start_at, task.duration_minutes).slice(11));
  if (homeBy === null) throw badRequest("Give a time to be home by (home_by).");
  homeBy = Math.max(homeBy, toMin(startLocal.slice(11)));

  const address = parseJson(patient.address_json, null);
  const zip = String(address?.postalCode ?? address?.zip ?? address?.text ?? "").match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  const chosen = input.start_landmark ? LANDMARKS.find((l) => l.id === input.start_landmark) : landmarkForZip(zip);
  const from = chosen ? { landmark: chosen.id, label: chosen.label, lastMile: input.last_mile_minutes ?? 5 } : null;

  const needs = approvedNeeds(db, patient.id);
  const result = findAlternatives({
    date,
    window: { start: startLocal.slice(11), homeBy: toHHMM(homeBy) },
    from,
    needs,
    name,
    minMinutes: input.min_minutes ?? 15,
  });

  return { task, result, name, date, startLocal, homeBy, commitments, from, needs };
}

// Reuse the same deterministic search at approval, without a network wait between
// checking the window and writing the calendar. Transit advisories are informational.
export function recheckAlternative(input, ctx, create) {
  const { task, result, startLocal, homeBy, date } = planWindow(input, ctx);
  const option = result.options.find(o => o.id === input.option_id);
  const choices = result.options.filter(o => o.kind === "venue" || homeBy - toMin(startLocal.slice(11)) >= 10);
  const reason = result.excluded.find(o => o.id === input.option_id)?.reason;
  if (task.status !== "scheduled" || date < ctx.now().date || !choices.includes(option) ||
      create.start_at.slice(0, 10) !== date || ctx.now().local > addMinutesLocal(create.start_at, APPROVAL_GRACE_MINUTES) ||
      addMinutesLocal(create.start_at, create.duration_minutes) > `${date}T${toHHMM(homeBy)}` ||
      (option.kind === "venue" && option.home_by !== addMinutesLocal(create.start_at, create.duration_minutes))) {
    const remaining = date >= ctx.now().date && task.status === "scheduled" ? choices.map(o => o.short_label) : [];
    return { reason: reason || "The proposed time or return window has changed.", remaining };
  }
  return null;
}

async function compute(input, ctx) {
  const { db, patient } = ctx;
  const { task, result, name, date, startLocal, homeBy, commitments, from, needs } = planWindow(input, ctx);
  const feed = await loadFeed();
  for (const o of result.options) o.transit = o.station_id ? await stationStatus(o.station_id, { start: o.leave_by, end: o.home_by }, { feed }) : null;
  const mbta = feedStatus(feed);
  if (mbta.status === "unavailable") result.unknowns.push(mbta.message);

  const deadlines = plainAll(
    db.prepare("SELECT id, title, latest_end FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND latest_end IS NOT NULL AND latest_end > ? AND latest_end <= ? ORDER BY latest_end").all(patient.id, startLocal, `${date}T${toHHMM(homeBy)}`),
  );

  return {
    task,
    data: {
      can_confirm: Boolean(task && !can(db, ctx.caregiverId, patient.id, "schedule.approve") && routineAllowed(db, patient.id, ctx.caregiverId, task.id)),
      // A parent who approves schedule changes can make the child's pick the plan in one step.
      can_apply: Boolean(task && can(db, ctx.caregiverId, patient.id, "schedule.approve")),
      escort_unavailable: Boolean(input.escort_unavailable),
      person: { name },
      replaces: task ? { task_id: task.id, title: task.title, start_at: task.start_at, end_at: addMinutesLocal(task.start_at, task.duration_minutes), status: task.status } : null,
      window: {
        date,
        start: startLocal,
        home_by: `${date}T${toHHMM(homeBy)}`,
        settle_minutes: commitments.length ? SETTLE_MINUTES : 0,
        reason: commitments.length ? `Home ${SETTLE_MINUTES} min before ${commitments.map((c) => `${c.title} at ${say(toMin(c.start_at.slice(11)))}`).join(" and ")}.` : null,
        commitments,
      },
      from: from ? { landmark_id: from.landmark, label: from.label, last_mile_minutes: from.lastMile, basis: input.start_landmark ? "Chosen by the caregiver" : "Nearest mapped public landmark to home (no address is used or sent)" } : null,
      needs: {
        step_free: needs.stepFree,
        quiet: needs.quiet,
        noise_triggers: needs.noiseTriggers,
        comfort: needs.comfort,
      },
      options: result.options,
      excluded: result.excluded,
      unknowns: result.unknowns,
      heads_up: deadlines.map((d) => `${d.title} must be done by ${say(toMin(d.latest_end.slice(11)))}.`),
      mbta,
      choice_prompt: choicePrompt(needs.communication),
      // Two picture cards. When the adult taking them out can't come, any outing needs another adult,
      // so the child chooses between the home activity and rest. Otherwise: the best outing and home.
      child_choices: (input.escort_unavailable
        ? [result.options.find((o) => o.kind === "home"), result.options.find((o) => o.kind === "rest")]
        : [result.options.find((o) => o.kind === "venue"), result.options.find((o) => o.kind === "home")]
      ).filter(Boolean).map((o) => o.id),
    },
  };
}

const windowInput = {
  task_id: taskRef.optional(),
  date: dateStr.optional().describe("Day of the item (default: today)."),
  start: hhmm.optional().describe("Start of the free time, when there is no calendar item."),
  home_by: hhmm.optional().describe("Latest time to be home. Default: a few minutes before the next meal, medication or fixed-time item."),
  start_landmark: z.enum(LANDMARK_IDS).optional().describe("Public landmark to start from, if not home."),
  last_mile_minutes: z.number().int().min(0).max(30).optional().describe("Minutes each way between home and the landmark (default 5)."),
  min_minutes: z.number().int().min(10).max(120).optional().describe("Shortest visit worth the trip (default 15)."),
  escort_unavailable: z.boolean().optional().describe("True when the adult who was taking them can't come. Outings then need another adult, so the picture choices are things to do at home (home activity and rest)."),
};

defineTool({
  name: "find_alternatives",
  description:
    "An outing fell through (\"Ruth can't come\", \"the park is closed\"): find feasible things to do instead in the same free time. Give task_id (the item that fell through, a task id or a source key like task.park_ruth). Access needs (step-free, quiet, noise triggers) come from the person's approved records. Returns options (venue, a home activity, and rest) each with the checks it passed, leave-by and home-by times, walking/rolling minutes and what the caregiver must still confirm; venues excluded with plain reasons; unknowns; MBTA accessibility status; and how the profile says to offer a choice. Read-only: to act on a choice use choose_alternative.",
  input: z.object(windowInput),
  agents: AGENTS,
  ui: true,
  handler: async (i, ctx) => (await compute(i, ctx)).data,
});

defineTool({
  name: "choose_alternative",
  description:
    "After find_alternatives: the person (or caregiver) picked an option. Prepares a schedule proposal that replaces the item that fell through with the chosen activity at the same time. Nothing changes until the caregiver approves it under Pending changes. Options are re-checked server-side; an option that no longer fits is refused with the reason.",
  input: z.object({
    task_id: taskRef,
    option_id: z.string().min(1).max(60),
    confirm_change: z.boolean().optional(),
    chosen_by: z.enum(["person", "caregiver"]).optional().describe("Who chose: the person themself, or the caregiver."),
    reason: z.string().min(3).max(300).optional().describe("Why the original item fell through, in the caregiver's words."),
    confirmed: z.array(z.string().max(400)).max(12).optional().describe("Confirm items the caregiver ticked."),
    date: dateStr.optional(),
    start_landmark: windowInput.start_landmark,
    last_mile_minutes: windowInput.last_mile_minutes,
    min_minutes: windowInput.min_minutes,
  }),
  mutates: true,
  agents: AGENTS,
  ui: true,
  handler: async (i, ctx) => {
    const { task, data } = await compute(i, ctx);
    if (task.status !== "scheduled" || data.window.date < ctx.now().date || addMinutesLocal(data.window.start, 10) > data.window.home_by)
      throw badRequest("This activity is no longer open or there is too little time left. Check the calendar again.");
    const option = data.options.find((o) => o.id === i.option_id);
    if (!option) {
      const dropped = data.excluded.find((x) => x.id === i.option_id);
      throw badRequest(dropped ? `${dropped.title} doesn't work now: ${dropped.reason}` : "That option isn't one of the current alternatives. Look again with find_alternatives.");
    }
    const name = data.person.name;
    const start = data.window.start;
    const duration =
      option.kind === "venue"
        ? toMin(option.home_by.slice(11)) - toMin(start.slice(11))
        : Math.max(10, Math.min(task.duration_minutes, toMin(data.window.home_by.slice(11)) - toMin(start.slice(11))));
    const confirmed = new Set(i.confirmed ?? []);
    const notes = [
      option.kind === "venue" ? `Leave ${say(toMin(option.leave_by.slice(11)))}; leave ${option.short_label} by ${say(toMin(option.leave_venue_by.slice(11)))}; home by ${say(toMin(option.home_by.slice(11)))}.` : null,
      ...option.checks.map((c) => `Checked: ${c.label}. ${c.detail}`),
      ...option.confirm.map((c) => `${confirmed.has(c) ? "Confirmed" : "Still to check"}: ${c}`),
      option.source?.url ? `Source: ${option.source.title} (checked ${option.source.checked_on}) ${option.source.url}` : null,
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 2000);
    const operations = [];
    if (task.status === "scheduled") operations.push({ op: "cancel", task_id: task.id, reason: (i.reason || `Replaced by ${option.short_label}`).slice(0, 500) });
    operations.push({ op: "create", title: option.kind === "rest" ? `Rest / break (instead of ${task.title})` : option.title, category: "recreation", start_at: start, duration_minutes: Math.max(1, duration), notes, requires_attention: true });
    const who = i.chosen_by === "person" ? `${name} chose` : "Chose";
    // A helper with a saved grant confirms within it; a parent who approves schedule changes applies
    // their own (or the child's) pick directly. Everyone else sends it to a parent for approval.
    const delegated = i.confirm_change && ctx.actor === "caregiver" && (data.can_confirm || data.can_apply);
    if (delegated && option.confirm.some(c => !confirmed.has(c))) throw badRequest("Confirm the outstanding checks before changing the plan.");
    return transaction(ctx.db, () => {
      let proposal = proposeChanges(ctx.db, {
        patientId: ctx.patient.id,
        caregiverId: ctx.caregiverId,
        actor: ctx.actor,
        requestSummary: `${i.reason ? `${i.reason}. ` : ""}${who} ${option.short_label} instead of ${task.title}.`.slice(0, 1000),
        operations,
        alternative: { task_id: task.id, option_id: option.id, confirmed_by_helper: Boolean(delegated), start_landmark: i.start_landmark,
          last_mile_minutes: i.last_mile_minutes, min_minutes: i.min_minutes },
        notes: [`Alternatives checked for ${data.window.date}, home by ${say(toMin(data.window.home_by.slice(11)))}.`],
      });
      if (delegated) {
        proposal = applyProposal(ctx.db, { patientId: ctx.patient.id, caregiverId: ctx.caregiverId, actor: ctx.actor,
          proposalId: proposal.id, recheck: (input, create) => recheckAlternative(input, ctx, create) }).proposal;
      }
      return { proposal_id: proposal.id, proposal, option: { id: option.id, title: option.title, kind: option.kind } };
    });
  },
});
