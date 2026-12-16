// Medication tools: documented schedules, instructions with citations, dose status recording,
// PRN records with documented-limit checks, quantity tracking and refill prediction.
// All arithmetic and validation live in server/care/medications.js.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { registerAgentInstructions } from "../llm/agents.js";
import { plainAll } from "../db/connection.js";
import { badRequest, addDays } from "../lib/util.js";
import {
  MED_STATUSES,
  PRN_STATUSES,
  STATUS_LABELS,
  allowedStatusesForRole,
  computeQuantity,
  getMedicationRow,
  listCurrentMedications,
  listDiscontinuedMedications,
  medicationDetail,
  medicationHistory,
  medicationOccurrences,
  prnStatus,
  recordInventoryCount,
  recordMedicationStatus,
  recordPrnDose,
  refillPredictions,
  assertDate,
} from "../care/medications.js";

const READ = "*";
// State-changing medication tools: the medication agent, and the central assistant only when the
// caregiver explicitly instructs it (agents must pass the caregiver's words as caregiver_statement).
const RECORDERS = ["medication", "assistant"];

const NOTE =
  "record_status: active = verified; needs_review = source not verified (recording blocked until reviewed); conflict = sources disagree (do not act on it; recording blocked). Never advise what to do about a missed, refused or held dose; refer to the prescriber or pharmacist.";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const callerStatement = z
  .string()
  .min(3)
  .max(500)
  .optional()
  .describe("Required when an agent records: the caregiver's explicit instruction, quoted (e.g. 'Mark Maya's 8am metformin as taken').");

/** Agents may only record on an explicit caregiver instruction, which is kept with the record. */
function agentNote(ctx, note, statement) {
  if (!ctx.actor.startsWith("agent:")) return note ?? null;
  if (!statement) throw badRequest("Recording on the caregiver's behalf needs their explicit instruction. Ask the caregiver to confirm, then pass their words as caregiver_statement.");
  const tag = `[Recorded by the ${ctx.actor.slice(6)} assistant on caregiver instruction: "${statement.slice(0, 300)}"]`;
  return note ? `${note} ${tag}` : tag;
}

defineTool({
  name: "get_active_medications",
  description: `List the patient's current medications (scheduled and as-needed/PRN): name, strength, dose, route, frequency, documented times, purpose, prescriber, food and special instructions, record status, open discrepancies and citations to the source documents. PRN entries include the last recorded dose and documented limits. Also returns which dose statuses the signed-in caregiver may record. ${NOTE}`,
  input: z.object({}),
  agents: READ,
  ui: true,
  handler: (_, ctx) => {
    const { db, patient } = ctx;
    const now = ctx.now();
    const meds = listCurrentMedications(db, patient.id, { today: now.date });
    const withPrn = meds.map((m) => (m.prn ? { ...m, prn_status: prnStatus(db, getMedicationRow(db, patient.id, m.id), now.local) } : m));
    return {
      today: now.date,
      medications: withPrn.filter((m) => !m.prn),
      prn_medications: withPrn.filter((m) => m.prn),
      medication_role: patient.medication_role ?? "reminder",
      allowed_statuses: allowedStatusesForRole(patient.medication_role),
      status_labels: STATUS_LABELS,
      note: NOTE,
    };
  },
});

defineTool({
  name: "get_medication_schedule",
  description:
    "Scheduled medication doses for a date range (default today), built only from documented administration times and the schedule's medication tasks, with each dose's recorded status. PRN medications are not scheduled. Use the returned scheduled_for value when recording a status.",
  input: z.object({ start_date: dateStr.optional(), end_date: dateStr.optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => {
    const today = ctx.now().date;
    const start = i.start_date ?? today;
    const end = i.end_date ?? start;
    assertDate(start, "start_date");
    assertDate(end, "end_date");
    if (end < start) throw badRequest("end_date must not be before start_date");
    if (end > addDays(start, 31)) throw badRequest("Ask for at most 31 days at a time");
    const { occurrences, meal_times } = medicationOccurrences(ctx.db, ctx.patient.id, { startDate: start, endDate: end, role: ctx.patient.medication_role });
    return {
      start_date: start,
      end_date: end,
      now: ctx.now().local,
      doses: occurrences,
      documented_meal_times: meal_times,
      allowed_statuses: allowedStatusesForRole(ctx.patient.medication_role),
      note: "Times come only from documented instructions or the generated schedule. Doses whose time is not documented are shown without a time and cannot be recorded until the time is documented or scheduled.",
    };
  },
});

defineTool({
  name: "get_medication_instructions",
  description:
    "Full documented instructions for one medication: directions (sig) exactly as written, dose, route, documented times, food and special instructions, related medication-food restrictions, PRN limits, prescriber and pharmacy, plus citations including the original prescription document and page.",
  input: z.object({ medication_id: z.string().min(1) }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => {
    const { db, patient } = ctx;
    const med = getMedicationRow(db, patient.id, i.medication_id);
    const detail = medicationDetail(db, patient.id, med, { today: ctx.now().date });
    const foodRules = plainAll(
      db
        .prepare(
          "SELECT id, description, record_status FROM dietary_restrictions WHERE patient_id = ? AND kind = 'medication_food' AND related_medication_id = ? AND record_status IN ('active','needs_review','conflict')",
        )
        .all(patient.id, med.id),
    );
    return {
      medication: detail,
      medication_food_restrictions: foodRules,
      prescription_documents: detail.source_documents.filter((d) => d.is_prescription_source),
      note: `${NOTE} Quote the sig exactly; do not paraphrase doses or timing.`,
    };
  },
});

defineTool({
  name: "record_medication_status",
  description: `Record what happened with one scheduled dose: ${MED_STATUSES.join(", ")}. "reminder_given" does not mean the dose was taken. "administered" is only allowed if the caregiver's medication role is "administer". Each dose can be recorded once. Updates the dose's schedule task. Blocked for medications with conflicting or unverified sources. Agents may call this only when the caregiver explicitly asks, passing their words as caregiver_statement. Never suggest what to do after a missed or refused dose.`,
  input: z.object({
    medication_id: z.string().min(1),
    scheduled_for: z.string().min(16).max(25).describe("Local date-time of the scheduled dose, YYYY-MM-DDTHH:MM (from get_medication_schedule)"),
    status: z.enum(MED_STATUSES),
    note: z.string().max(1000).optional(),
    task_id: z.string().optional(),
    client_op_id: z.string().max(100).optional(),
    caregiver_statement: callerStatement,
  }),
  mutates: true,
  agents: RECORDERS,
  ui: true,
  handler: (i, ctx) =>
    recordMedicationStatus({
      db: ctx.db,
      patientId: ctx.patient.id,
      caregiverId: ctx.caregiverId,
      medicationId: i.medication_id,
      scheduledFor: i.scheduled_for,
      status: i.status,
      note: agentNote(ctx, i.note, i.caregiver_statement),
      taskId: i.task_id ?? null,
      clientOpId: i.client_op_id ?? null,
      actor: ctx.actor,
      now: ctx.now().local,
    }),
});

defineTool({
  name: "get_prn_status",
  description:
    "For as-needed (PRN) medications: last recorded dose, doses in the last 24 hours and today, and the documented minimum interval and maximum doses per day. Facts only; never say whether a dose should be given.",
  input: z.object({ medication_id: z.string().optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => {
    const { db, patient } = ctx;
    const meds = i.medication_id
      ? [getMedicationRow(db, patient.id, i.medication_id)]
      : listCurrentMedications(db, patient.id, { today: ctx.now().date }).filter((m) => m.prn).map((m) => getMedicationRow(db, patient.id, m.id));
    return { prn: meds.filter((m) => m.prn).map((m) => ({ name: m.name, prn_indication: m.prn_indication, ...prnStatus(db, m, ctx.now().local) })) };
  },
});

defineTool({
  name: "record_prn_dose",
  description:
    "Record an as-needed (PRN) dose that was given. The dose is checked against the documented minimum interval and maximum doses per day; if it would exceed a documented limit it is NOT recorded and warnings are returned, unless confirm_limit_exceeded is true because the caregiver confirms the dose was already given. Agents may call this only when the caregiver explicitly asks (pass caregiver_statement) and must never set confirm_limit_exceeded without the caregiver's explicit confirmation. Never advise on dosing.",
  input: z.object({
    medication_id: z.string().min(1),
    taken_at: z.string().max(25).optional().describe("Local date-time the dose was given, YYYY-MM-DDTHH:MM; default now"),
    status: z.enum(PRN_STATUSES).optional(),
    units: z.number().positive().max(100).optional(),
    note: z.string().max(1000).optional(),
    confirm_limit_exceeded: z.boolean().optional(),
    client_op_id: z.string().max(100).optional(),
    caregiver_statement: callerStatement,
  }),
  mutates: true,
  agents: RECORDERS,
  ui: true,
  handler: (i, ctx) =>
    recordPrnDose({
      db: ctx.db,
      patientId: ctx.patient.id,
      caregiverId: ctx.caregiverId,
      medicationId: i.medication_id,
      takenAt: i.taken_at ?? null,
      status: i.status ?? "taken",
      units: i.units ?? null,
      note: agentNote(ctx, i.note, i.caregiver_statement),
      confirmLimitExceeded: Boolean(i.confirm_limit_exceeded),
      clientOpId: i.client_op_id ?? null,
      actor: ctx.actor,
      now: ctx.now().local,
    }),
});

defineTool({
  name: "record_inventory_count",
  description: "Record a caregiver's physical count of a medication's remaining supply (in its dispensing unit, e.g. tablets). The latest count overrides the dispensed-minus-recorded estimate.",
  input: z.object({
    medication_id: z.string().min(1),
    count: z.number().min(0).max(100000),
    note: z.string().max(500).optional(),
    caregiver_statement: callerStatement,
  }),
  mutates: true,
  agents: RECORDERS,
  ui: true,
  handler: (i, ctx) =>
    recordInventoryCount({ db: ctx.db, patientId: ctx.patient.id, caregiverId: ctx.caregiverId, medicationId: i.medication_id, count: i.count, note: agentNote(ctx, i.note, i.caregiver_statement) }),
});

defineTool({
  name: "get_remaining_medication_quantity",
  description:
    "Remaining supply per medication: the latest caregiver count, or dispensed quantity minus doses recorded in this app (using documented units per dose). Returns 'unknown' with the reason when it cannot be computed; never guess.",
  input: z.object({ medication_id: z.string().optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => {
    const { db, patient } = ctx;
    const meds = i.medication_id
      ? [getMedicationRow(db, patient.id, i.medication_id)]
      : listCurrentMedications(db, patient.id, { today: ctx.now().date }).map((m) => getMedicationRow(db, patient.id, m.id));
    return { quantities: meds.map((m) => computeQuantity(db, m)) };
  },
});

defineTool({
  name: "calculate_refill_requirement",
  description:
    "Deterministic refill prediction per current medication: remaining quantity, daily use from the documented schedule, days remaining, estimated run-out date, reorder-by date (7-day lead time), refills remaining, documented next fill date, and whether a new prescription is needed. Unknown inputs give 'unknown', never a guess.",
  input: z.object({ medication_id: z.string().optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => ({ today: ctx.now().date, refills: refillPredictions(ctx.db, ctx.patient.id, { today: ctx.now().date, medicationId: i.medication_id ?? null }) }),
});

defineTool({
  name: "list_discontinued_medications",
  description: "Medications that were discontinued, ended, superseded or inactive, with dates, reasons and citations. Never recommend restarting a discontinued medication.",
  input: z.object({}),
  agents: READ,
  ui: true,
  handler: (_, ctx) => ({ medications: listDiscontinuedMedications(ctx.db, ctx.patient.id, { today: ctx.now().date }), note: "These are not current. Do not suggest giving them." }),
});

defineTool({
  name: "get_medication_history",
  description: "Recorded dose events (scheduled and PRN), newest first, optionally for one medication and a date range: status, time, who recorded it and notes.",
  input: z.object({ medication_id: z.string().optional(), start_date: dateStr.optional(), end_date: dateStr.optional(), limit: z.number().int().min(1).max(500).optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => ({
    events: medicationHistory(ctx.db, ctx.patient.id, { medicationId: i.medication_id ?? null, startDate: i.start_date ?? null, endDate: i.end_date ?? null, limit: i.limit ?? 100 }),
  }),
});

registerAgentInstructions(
  "medication",
  `You are the medication management agent. You help the caregiver follow the documented medication plan: today's and upcoming doses, documented instructions, recording dose status, PRN records, supply and refills.
Hard rules:
- Never prescribe, recommend, start, stop or change a medication, dose or time. Never suggest a discontinued medication.
- Never say what to do after a missed, late, refused or held dose, and never suggest doubling up. Say you cannot advise on that and refer the caregiver to the prescriber or pharmacist (give their names from the record when available).
- Do not analyse drug-drug or drug-food interactions beyond repeating instructions documented in the patient's records.
- Quote directions (sig) and food/special instructions exactly as documented, with the document and page.
- "Reminder given" does not mean the dose was taken. Only record "administered" if the tool allows it for this caregiver.
- Record a status, PRN dose or inventory count only when the caregiver explicitly tells you to, and pass their words as caregiver_statement. If anything is ambiguous (which dose, which time, which status), ask first.
- If a PRN dose would exceed a documented limit, show the warning exactly and do not confirm it unless the caregiver explicitly confirms the dose was already given. Never call a dose safe.
- Medications with record_status conflict or needs_review cannot be recorded: say the sources disagree or are unverified and point to the open discrepancy.
- Quantities and refill dates come only from the tools; if a tool says unknown, say unknown and suggest entering an inventory count.`,
);
