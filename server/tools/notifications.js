// Notification, briefing and proactive-monitoring tools. The monitor agent handles operational
// responsibilities only (reminders, overdue follow-up, briefings, refills by recorded count,
// open discrepancies, schedule conflicts); it never monitors health or diagnoses.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { registerAgentInstructions } from "../llm/agents.js";
import { KINDS, PrefsPatchSchema, getPreferences, updatePreferences, listNotifications, markRead, unreadCount } from "../notifications/index.js";
import { generateBriefing, listBriefings } from "../notifications/briefings.js";
import { overdueTasks } from "../notifications/optional.js";
import { badRequest } from "../lib/util.js";

registerAgentInstructions(
  "monitor",
  `You are the proactive monitoring agent. You handle operational responsibilities only: upcoming reminders, tasks with no status recorded, the morning briefing and end-of-day summary, refill timing based on recorded counts, unresolved discrepancies that need clarification, and schedule conflicts.
You do not monitor health. Do not interpret symptoms, vital signs, test results or behavior, and never diagnose or predict anything clinical.
When a task or dose has no status or was missed, ask the caregiver to record what happened. Never suggest giving a missed dose late, doubling up or skipping; questions about a missed dose go to the prescriber or pharmacist.
Safety-critical discrepancies must be clarified by an appropriate person; never pick one of the conflicting values.
When you phrase a briefing, use only the facts you are given, keep every time, name, dose and number exactly as written, keep warnings about disputed records, and add no advice. Be brief: short sections and bullets.`,
);

defineTool({
  name: "get_notifications",
  description:
    "List the caregiver's notifications for the active patient (reminders, tasks with no status, refills, discrepancies, conflicts, briefings), newest first, with unread count. Set unread_only to see only unread ones.",
  input: z.object({
    unread_only: z.boolean().optional(),
    kind: z.string().max(40).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    scope: z.enum(["patient", "all"]).optional().describe("'all' = every patient the caregiver cares for (app UI only)"),
  }),
  agents: ["assistant", "monitor"],
  ui: true,
  handler: (i, { db, caregiverId, patient, actor }) => {
    const all = i.scope === "all" && actor === "caregiver";
    const opts = { patientId: all ? null : patient.id, unreadOnly: Boolean(i.unread_only), kind: i.kind ?? null, limit: i.limit ?? 30 };
    return { notifications: listNotifications(db, caregiverId, opts), unread_count: unreadCount(db, caregiverId, { patientId: all ? null : patient.id }) };
  },
});

defineTool({
  name: "mark_notification_read",
  description: "Mark one notification as read (notification_id), or all of the active patient's notifications (all = true).",
  input: z.object({ notification_id: z.string().optional(), all: z.boolean().optional() }),
  mutates: true,
  agents: ["assistant"],
  ui: true,
  handler: (i, { db, caregiverId, patient }) => {
    if (!i.notification_id && !i.all) throw badRequest("Give notification_id or all = true");
    const changed = markRead(db, caregiverId, { id: i.notification_id ?? null, all: Boolean(i.all), patientId: patient.id });
    return { marked_read: changed, unread_count: unreadCount(db, caregiverId, { patientId: patient.id }) };
  },
});

defineTool({
  name: "get_notification_preferences",
  description: "Get the caregiver's notification settings: quiet hours, reminder lead times, briefing times and per-kind in-app switches.",
  input: z.object({}),
  access: "caregiver",
  agents: ["assistant", "monitor"],
  ui: true,
  handler: (_, { db, caregiverId }) => ({ preferences: getPreferences(db, caregiverId), kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.label])) }),
});

// Caregiver-only (no agents): notification settings must never be steerable by document text.
defineTool({
  name: "update_notification_preferences",
  description: "Caregiver-only: change notification settings (partial update).",
  input: PrefsPatchSchema,
  access: "caregiver",
  mutates: true,
  agents: [],
  ui: true,
  handler: (i, { db, caregiverId }) => ({ preferences: updatePreferences(db, caregiverId, i) }),
});

defineTool({
  name: "generate_daily_briefing",
  description:
    "Get (or create) the morning briefing (kind 'morning': today's schedule, appointments, medications, therapy, meals, open items, discrepancies, refills) or end-of-day summary (kind 'evening': completed, missed, still open, upcoming, tomorrow) for a date (default today). Returns markdown built from the records; it is an operational summary, not a clinical record.",
  input: z.object({
    kind: z.enum(["morning", "evening"]),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    refresh: z.boolean().optional().describe("regenerate even if one exists for that day"),
  }),
  mutates: true,
  agents: ["monitor", "assistant"],
  ui: true,
  handler: async (i, { db, caregiverId, patient, actor }) => {
    const prefs = getPreferences(db, caregiverId);
    // Agents phrase the result themselves; only the app UI asks the model to rephrase.
    const useModel = actor === "caregiver" && prefs.briefings.model_phrasing;
    return { briefing: await generateBriefing({ db, caregiverId, patientId: patient.id, kind: i.kind, date: i.date ?? null, refresh: Boolean(i.refresh), useModel }) };
  },
});

defineTool({
  name: "get_briefings",
  description: "List recent morning briefings and end-of-day summaries for the active patient (newest first).",
  input: z.object({ kind: z.enum(["morning", "evening"]).optional(), limit: z.number().int().min(1).max(60).optional() }),
  agents: ["assistant", "monitor"],
  ui: true,
  handler: (i, { db, caregiverId, patient }) => ({ briefings: listBriefings(db, { caregiverId, patientId: patient.id, kind: i.kind ?? null, limit: i.limit ?? 14 }) }),
});

defineTool({
  name: "get_overdue_tasks",
  description:
    "List the active patient's scheduled tasks from the last 24 hours that are past their time (plus a grace period) with no outcome recorded. A reminder alone leaves intake unconfirmed. For medication tasks, ask the caregiver to record what happened; never suggest giving a missed dose late or doubling up.",
  input: z.object({ grace_minutes: z.number().int().min(0).max(240).optional() }),
  agents: ["monitor", "assistant", "scheduling", "medication"],
  ui: true,
  handler: async (i, { db, caregiverId, patient, now }) => {
    const prefs = getPreferences(db, caregiverId);
    const local = now().local;
    const { tasks, source } = await overdueTasks({ db, patientId: patient.id, nowLocal: local, graceMinutes: i.grace_minutes ?? prefs.overdue_grace_minutes, lookbackHours: 24 });
    return {
      as_of: local,
      tasks: tasks
        .filter((t) => !t.caregiver_id || t.caregiver_id === caregiverId)
        .map((t) => ({ id: t.id, category: t.category, title: t.title, start_at: t.start_at, constraint_type: t.constraint_type, linked_table: t.linked_table, linked_id: t.linked_id, reminder_only: Boolean(t.reminder_only) })),
      source,
      note: "Record what happened for each task. Questions about a missed or late dose go to the prescriber or pharmacist; the app does not advise on missed doses.",
    };
  },
});
