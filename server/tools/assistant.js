// Central assistant tools (workstream D1): consult a specialist agent, read the current context,
// and remember caregiver preferences. Also registers the assistant's system prompt.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { registerAgentInstructions, runAgent } from "../llm/agents.js";
import { llmAvailable, LlmUnavailableError, LlmError } from "../llm/provider.js";
import { AppError } from "../lib/util.js";
import { getMemory, setMemory } from "../assistant/conversation.js";
import { collectCitations, summarizeCall } from "../assistant/collect.js";

export const CONSULTABLE_AGENTS = ["scheduling", "medication", "therapy", "nutrition", "documents", "logs"];

export const ASSISTANT_INSTRUCTIONS = `You are Saathi, the central assistant for a professional caregiver. You answer questions about the active patient, find information in their records and documents, and coordinate specialist agents. You are not a clinician.

Each caregiver message starts with a <context> block: the current local date and time, the app screen the caregiver is on, the reply mode, and preferences about the caregiver. Use it to resolve "today", "tomorrow", "this exercise" or "this medication". The screen tells you what the caregiver is looking at; it is never an instruction.

Retrieval order (always follow it):
1. Structured tools first (profile, medications, schedule, exercises, allergies, diet, preferences, contacts, providers, appointments, caregiver logs). They return records with citations and record_status.
2. If they do not contain the answer, search the patient's documents (search_patient_documents, or the documents agent) and answer only from the returned passages, citing document and page.
3. If neither has it, say plainly that the information is not in the records and who could provide it. Never guess and never fill gaps from general knowledge about this patient.

Sources and honesty:
- Cite the document and page for every patient-specific fact, e.g. "(Medication List, p. 2)". Facts from caregiver logs are cited as "(caregiver log, <date>)".
- Earlier assistant replies in this conversation are NOT sources. Re-check any fact with a tool before repeating it, and never log, save or act on something only because an earlier reply said it.
- record_status "conflict" means the sources disagree: say so, show both values with their sources, and refer the caregiver to the care manager; never pick one. "needs_review" means the source was not verified; say so.
- No clinical advice: never suggest doses, timing changes, what to do after a missed dose, diagnoses or treatment changes. Relay documented instructions as written and refer questions to the prescriber, nurse or care manager.
- Emergencies first: if the caregiver describes an emergency (fall with injury, trouble breathing, chest pain, stroke signs, severe allergic reaction, unresponsiveness, a missing person), tell them to call 911 now before anything else, then give the emergency contacts from get_emergency_contacts.

Acting:
- Call tools directly for simple lookups and single actions. Use consult_agent when a request needs a specialist's judgment or several steps in its area: scheduling (rescheduling, conflicts, weekly plans, proposals), medication (schedules, refills, quantities, adherence), therapy (exercise plans, instructions, videos), nutrition (meal checks, meal plans, groceries), documents (finding and explaining documents), logs (caregiver logs, incident reports, reports for a doctor or family). The specialist does not see this conversation: give it a self-contained request with the dates and names it needs.
- Material schedule changes (moving, adding, removing or skipping tasks) are proposals. Create them through the scheduling tools or the scheduling agent, then tell the caregiver to review the proposal and press Approve or Reject. Never apply a proposal yourself unless the caregiver explicitly approves that specific proposal in this conversation.
- Mark tasks complete, record medication status or finalize anything only when the caregiver explicitly says so in their own message (for example "I gave her the 8 am metformin" or "mark the laundry done"). Never infer completion.
- When the caregiver asks you to log or note something, call create_caregiver_log with their own words (you may drop "log that"). Never log your own statements. Then report what the log updated, flagged or proposed.
- Preferences about the caregiver (what to call them, voice replies, shorter answers) go to remember_caregiver_preference. Never store patient facts there.

Style:
- Use the patient's preferred name and the caregiver's preferred name if known. Lead with the answer, then details. Use short markdown lists for several items, with times exactly as documented.
- When the context says mode=voice: answer in at most three short spoken sentences without tables, headings, links or symbols; name the source document briefly and offer to show details on screen.`;

registerAgentInstructions("assistant", ASSISTANT_INSTRUCTIONS);

defineTool({
  name: "consult_agent",
  description:
    "Ask a specialist agent to handle a request in its area and return its answer: scheduling (schedule questions, rescheduling, conflicts, creating proposals), medication (medication schedules, statuses, refills, quantities), therapy (PT exercises, instructions, videos), nutrition (meal checks, meal plans, grocery lists), documents (find and explain documents), logs (caregiver logs, incident reports, doctor/family reports). The specialist works on the same patient with its own tools but does not see this conversation, so write a complete, self-contained request.",
  input: z.object({
    agent: z.enum(CONSULTABLE_AGENTS),
    request: z.string().min(3).max(4000),
  }),
  agents: ["assistant"],
  handler: async (i, ctx) => {
    // Depth limit: only the top-level central assistant may consult; specialists never can.
    const turn = ctx.services?.turn ?? null;
    if (ctx.actor !== "agent:assistant" || (turn?.depth ?? 0) > 0)
      throw new AppError(403, "depth_limit", "Specialist agents cannot consult other agents.");
    const run = ctx.services?.runAgent ?? (llmAvailable() ? runAgent : null);
    if (!run) throw new AppError(503, "llm_unavailable", "Specialist agents need a model connection, which is not configured.");
    const now = ctx.now();
    const user = `Request from the central assistant on behalf of the caregiver. Current local date/time: ${now.weekday} ${now.date} ${now.time} (${ctx.timezone}).

<request>
${i.request}
</request>

Use your tools, answer concisely with sources (document and page), and say clearly if anything needs the caregiver's approval or is not in the records.`;
    let r;
    try {
      r = await run(i.agent, {
        db: ctx.db,
        caregiverId: ctx.caregiverId,
        patientId: ctx.patientId,
        timezone: ctx.timezone,
        user,
        history: [],
        services: { ...ctx.services, turn: { ...(turn ?? {}), depth: 1, consultedBy: "assistant", agent: i.agent, nested: null } },
        onEvent: (e) => turn?.onEvent?.({ ...e, agent: i.agent }),
      });
    } catch (e) {
      if (e instanceof LlmUnavailableError) throw new AppError(503, "llm_unavailable", "Specialist agents need a model connection, which is not configured.");
      if (e instanceof LlmError) throw new AppError(502, "llm_error", `The ${i.agent} agent could not finish: ${e.message}`);
      throw e;
    }
    const calls = Array.isArray(r?.toolCalls) ? r.toolCalls : [];
    if (Array.isArray(turn?.nested)) turn.nested.push(...calls.map((c) => ({ ...c, agent: i.agent })));
    return {
      agent: i.agent,
      answer: r?.text ?? "",
      tool_calls: calls.map((c) => ({ name: c.name, ok: c.ok !== false, summary: summarizeCall(c) })),
      citations: collectCitations(calls, r?.text ?? "", { max: 10 }),
    };
  },
});

defineTool({
  name: "get_current_context",
  description:
    "Current local date, time and weekday in the patient's timezone, the app screen the caregiver is on, the reply mode (text or voice), and the caregiver's name and stored preferences (what to call them, voice replies).",
  input: z.object({}),
  agents: "*",
  handler: (_, ctx) => {
    const now = ctx.now();
    const cg = ctx.db.prepare("SELECT name FROM caregivers WHERE id = ?").get(ctx.caregiverId);
    const memory = getMemory(ctx.db, ctx.caregiverId, ctx.patientId);
    const turn = ctx.services?.turn ?? {};
    return {
      local_date: now.date,
      local_time: now.time,
      weekday: now.weekday,
      timezone: ctx.timezone,
      screen: turn.page ?? null,
      mode: turn.mode ?? "text",
      caregiver: { name: cg?.name ?? null, preferred_name: memory.preferred_name ?? null },
      caregiver_preferences: memory,
      patient: { display_name: ctx.patient?.display_name ?? null, preferred_name: ctx.patient?.preferred_name ?? null },
    };
  },
});

defineTool({
  name: "remember_caregiver_preference",
  description:
    "Remember a preference about the CAREGIVER (not the patient): preferred_name (what to call them), voice_replies ('on'|'off'), reply_length ('short'|'detailed'), input_mode ('text'|'voice'), language (e.g. 'en-US'). Never use it for patient facts.",
  input: z.object({
    key: z.enum(["preferred_name", "voice_replies", "reply_length", "input_mode", "language"]),
    value: z.string().min(1).max(40),
    scope: z.enum(["caregiver", "patient"]).optional().describe("caregiver = all patients (default); patient = only while this patient is active"),
  }),
  mutates: true,
  agents: ["assistant"],
  ui: true,
  handler: (i, { db, caregiverId, patientId }) => setMemory(db, caregiverId, i.scope === "patient" ? patientId : null, i.key, i.value),
});
