// Assistant, speech and printable report routes (workstream D1).
//   GET  /api/patients/:patientId/assistant/conversation
//   POST /api/patients/:patientId/assistant/messages   {text, mode, page}  JSON, or SSE with Accept: text/event-stream
//   POST /api/patients/:patientId/assistant/escalations {kind, channel, contact_name?, request}  break-glass press (audit + parent notification)
//   POST /api/patients/:patientId/assistant/reset
//   GET  /api/patients/:patientId/reports/:reportId                       printable doctor/family report (HTML)
//   GET  /api/patients/:patientId/incident-reports/:incidentId/print      printable incident report (HTML)
//   GET  /api/speech/config ; POST /api/speech/transcribe (multipart audio) ; POST /api/speech/synthesize {text}
import { isGreeting } from "../assistant/chat-context.js";
import { chatScope } from "../assistant/scope.js";
import { z } from "zod";
import { assertPatientAccess } from "../security/auth.js";
import { slidingWindow } from "../lib/rate-limit.js";
import { limits as costLimits } from "../llm/budget.js";
import { llmMode, llmAvailable } from "../llm/provider.js";
import { plain } from "../db/connection.js";
import { AppError, badRequest, notFound, newId, nowIso, toJson } from "../lib/util.js";
import { notify } from "../notifications/index.js";
import { handleAssistantMessage, conversationView, forceRules, isFamilyRole } from "../assistant/orchestrator.js";
import { suggestionsFor } from "../assistant/suggest.js";
import { localNow } from "../lib/util.js";
import { createConversation, getMemory } from "../assistant/conversation.js";
import { refreshProposals } from "../assistant/collect.js";
import { renderIncidentReport } from "../assistant/report.js";
import { speechStatus, transcribe, synthesize, SpeechNotConfiguredError, speechProvider } from "../integrations/speech.js";

const messageLimit = () => Math.min(4000, Math.max(1, Math.floor(costLimits().maxMessageChars)));
const MessageBody = z.object({
  document_ids: z.array(z.string().min(1).max(100)).max(50).optional(),
  text: z.string().min(1).max(4000),
  shortcut: z.enum(["profile", "help"]).optional(),
  mode: z.enum(["text", "voice"]).optional(),
  page: z
    .union([
      z.string().max(300),
      z.object({ path: z.string().max(300), label: z.string().max(80).optional(), detail: z.string().max(300).optional() }),
    ])
    .nullable()
    .optional(),
});

// Rate limits on Ask Saathi messages. Per IP (req.ip honours exactly one proxy hop, see app.js): past
// it, a friendly 429. Per session: past it the model is skipped and the rules path answers, saying so.
const TEN_MINUTES = 10 * 60_000;
// Unit tests ask many questions from one address, so limits are off there unless a test sets them.
const limitFrom = (name, dflt) => (process.env[name] ? Number(process.env[name]) : process.env.NODE_ENV === "test" ? Infinity : dflt);

const EscalationBody = z.object({
  kind: z.enum(["fixed_medicine", "fixed_allergy", "fixed_safety", "obvious_danger", "safeguarding"]),
  channel: z.enum(["call", "911"]),
  contact_name: z.string().max(120).optional(),
  // The refusal the server stored (its assistant message id). What was refused comes from there.
  refusal_id: z.string().min(1).max(64),
  request: z.string().max(300).optional(),
});

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
};

const TOOL_LABELS = {
  consult_agent: "Asking a specialist",
  get_emergency_contacts: "Looking up contacts",
  get_patient_allergies: "Checking allergies",
  get_patient_profile: "Reading the profile",
  get_patient_preferences: "Checking preferences",
  get_dietary_restrictions: "Checking dietary restrictions",
  get_medical_summary: "Reading the medical summary",
  get_healthcare_providers: "Looking up providers",
  get_open_discrepancies: "Checking discrepancies",
  search_patient_documents: "Searching documents",
  create_caregiver_log: "Saving to the caregiver log",
  retrieve_caregiver_logs: "Reading the caregiver log",
  generate_patient_report: "Preparing a report",
  get_current_context: "Checking the date and screen",
  get_shift: "Checking today's plan",
  get_shift_summary: "Checking today's plan",
  get_schedule: "Checking today's plan",
  find_available_time_slots: "Finding an open time",
  detect_schedule_conflicts: "Checking for overlaps",
  draft_today_event: "Preparing a calendar preview",
  approved_notes: "Reading the family's notes",
  find_alternatives: "Finding things to do instead",
  plan_after_delay: "Working out what still fits",
};
function labelFor(name) {
  const base = String(name ?? "").replace(/^records:/, "");
  if (TOOL_LABELS[base]) return TOOL_LABELS[base];
  if (/medic/.test(base)) return "Checking medications";
  if (/exercis|therapy|pt_/.test(base)) return "Checking the therapy plan";
  if (/meal|nutrition|food|grocer/.test(base)) return "Checking nutrition";
  if (/schedul|task|proposal/.test(base)) return "Checking the schedule";
  if (/appointment/.test(base)) return "Checking appointments";
  if (/document/.test(base)) return "Searching documents";
  return "Working";
}

// Characters sent to Google text-to-speech per account per UTC day.
const ttsChars = new Map();

export default async function assistantRoutes(app) {
  const db = app.db;
  const ipLimit = slidingWindow({ limit: limitFrom("SAATHI_RATE_PER_IP", 20), windowMs: TEN_MINUTES });
  const sessionModelLimit = slidingWindow({ limit: limitFrom("SAATHI_MODEL_PER_SESSION", 12), windowMs: TEN_MINUTES });

  // OCR creates a draft for the caregiver to review. No chat message or record is saved here.
  app.post("/api/patients/:patientId/assistant/photo-text", async (req) => {
    assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    if (!app.services.readPhoto) throw badRequest("Photo reading is unavailable in this visit.");
    if (!req.isMultipart()) throw badRequest("Choose an image.");
    const file = await req.file({ limits: { files: 1, fileSize: 6 * 1024 * 1024 } });
    if (!file || !["image/jpeg", "image/png", "image/webp", "image/heic","image/heif"].includes(file.mimetype))
      throw badRequest("Choose a JPEG, PNG, WebP or HEIC image.");
    const data = await file.toBuffer();
    if (file.file.truncated) throw badRequest("Use a photo under 6 MB.");
    const text = await app.services.readPhoto(data).catch(() => "");
    if (!text) throw badRequest("I couldn't read text in that photo. Try a clearer picture or type the question.");
    if (text.length > 4000) throw badRequest("Photograph a shorter section so you can review all the text.");
    return {text};
  });

  app.get("/api/patients/:patientId/assistant/conversation", async (req) => {
    const caregiverId = req.session.caregiver_id;
    assertPatientAccess(db, caregiverId, req.params.patientId);
    const scope = chatScope(db, caregiverId, req.params.patientId, req.query.documents?.split(","));
    const familyModel = isFamilyRole(db, caregiverId, req.params.patientId) && app.services.familyModel;
    const view = conversationView(db, caregiverId, req.params.patientId, { scopeKey: scope.key });
    for (const m of view.messages) if (m.display?.proposals?.length) m.display.proposals = refreshProposals(db, req.params.patientId, m.display.proposals);
    const patient = assertPatientAccess(db, caregiverId, req.params.patientId);
    return {
      ...view,
      max_message_chars: messageLimit(),
      // The header says which mode answers: the model (with checks before and after) or the rules only.
      llm: { mode: forceRules() ? "rules" : familyModel || llmMode(), available: Boolean(familyModel || llmAvailable()) && !forceRules(), forced_rules: forceRules() },
      photo_text: Boolean(app.services.readPhoto),
      // Family accounts: questions from the child's own schedule and notes. Others keep the page examples.
      suggestions: !scope.key && isFamilyRole(db, caregiverId, patient.id) ? suggestionsFor({ db, patientId: patient.id, patient, now: localNow(patient.timezone || "America/New_York") }) : null,
      speech: app.services.speechStatus ?? speechStatus(),
      caregiver_preferences: getMemory(db, caregiverId, req.params.patientId),
    };
  });

  // Break-glass: the helper pressed Call/911 under a safety refusal. Only the press is recorded
  // (audit log) and the child's parents get an in-app notification. Saathi sends nothing itself, and
  // the refusal itself never writes anything.
  app.post("/api/patients/:patientId/assistant/escalations", async (req) => {
    const patient = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    const parsed = EscalationBody.safeParse(req.body);
    if (!parsed.success) throw badRequest("Invalid escalation.");
    const e = parsed.data;
    // The press must point at a refusal Saathi stored, in this caregiver's conversation about this
    // child, with the same kind. Its request text is the one used; the browser's is ignored.
    const stored = db
      .prepare(
        `SELECT m.id, m.display_json FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE m.id = ? AND m.role = 'assistant' AND c.caregiver_id = ? AND c.patient_id = ?`,
      )
      .get(e.refusal_id, req.session.caregiver_id, patient.id);
    let refusal = null;
    try {
      refusal = stored ? JSON.parse(stored.display_json ?? "null")?.escalate ?? null : null;
    } catch {
      refusal = null;
    }
    if (!refusal) throw notFound("That refusal wasn't found.");
    if (refusal.kind !== e.kind) throw badRequest("The escalation doesn't match the refusal.");
    const contact = e.contact_name && (refusal.contacts ?? []).some((c) => c.name === e.contact_name) ? e.contact_name : null;
    // One press per refusal, channel and contact is recorded; a repeat changes nothing.
    const seen = db
      .prepare("SELECT 1 FROM audit_log WHERE action = 'break_glass' AND target_table = 'conversation_messages' AND target_id = ? AND caregiver_id = ? AND json_extract(details_json, '$.channel') = ? AND IFNULL(json_extract(details_json, '$.contact_name'), '') = ?")
      .get(stored.id, req.session.caregiver_id, e.channel, contact ?? "");
    if (seen) return { logged: false, duplicate: true, notified: 0 };
    e.request = String(refusal.request ?? "").slice(0, 300);
    e.contact_name = contact ?? undefined;
    const me = db.prepare("SELECT name FROM caregivers WHERE id = ?").get(req.session.caregiver_id)?.name || "A helper";
    const id = newId();
    db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(
      id,
      req.session.caregiver_id,
      patient.id,
      "caregiver",
      "break_glass",
      "conversation_messages",
      stored.id,
      toJson({ kind: e.kind, channel: e.channel, contact_name: e.contact_name ?? null, request: e.request, refusal_id: stored.id }),
      nowIso(),
    );
    const parents = db.prepare("SELECT caregiver_id FROM caregiver_patients WHERE patient_id = ? AND role = 'parent' AND caregiver_id <> ?").all(patient.id, req.session.caregiver_id);
    const name = patient.preferred_name || patient.first_name || patient.display_name;
    const how = e.channel === "911" ? "chose Call 911" : `chose to ${e.channel} ${e.contact_name ?? "the family"}`;
    let notified = 0;
    for (const p of parents) {
      const r = await notify({
        db,
        caregiverId: p.caregiver_id,
        patientId: patient.id,
        kind: "escalation",
        severity: "urgent",
        title: `${me} reached for the family about ${name}`,
        // A possible safeguarding concern is reported without any of the message.
        body: e.kind === "safeguarding" ? `${me} may have a concern about a child's safety and ${how}. Please get in touch with them.` : `Saathi refused ${e.kind === "obvious_danger" ? "something unsafe" : `a ${e.kind === "fixed_medicine" ? "medicine" : e.kind === "fixed_allergy" ? "allergy" : "safety-rule"} change`}, and ${me} ${how}. They asked: "${e.request}"`,
        dedupeKey: `escalation:${id}:${p.caregiver_id}`,
        related: { table: "audit_log", id },
      });
      if (r.created) notified++;
    }
    return { logged: true, notified };
  });

  app.post("/api/patients/:patientId/assistant/reset", async (req) => {
    assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    const scope = chatScope(db, req.session.caregiver_id, req.params.patientId, req.body?.document_ids);
    const conv = createConversation(db, req.session.caregiver_id, req.params.patientId, null, scope.key);
    return { conversation_id: conv.id, messages: [] };
  });

  app.post("/api/patients/:patientId/assistant/messages", async (req, reply) => {
    // Access first, so another family's caregiver learns nothing from validation errors.
    assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    const maxChars = messageLimit();
    if (typeof req.body?.text === "string" && req.body.text.trim().length > maxChars) throw badRequest(`Messages can be up to ${maxChars} characters. Please shorten it.`);
    const parsed = MessageBody.safeParse(req.body);
    if (!parsed.success) throw badRequest(`A message text is required (up to ${maxChars} characters).`);
    const caregiverId = req.session.caregiver_id;
    const { patientId } = req.params;
    assertPatientAccess(db, caregiverId, patientId); // before streaming so errors map to HTTP status
    const perIp = ipLimit.take(req.ip);
    if (!perIp.ok) {
      reply.header("retry-after", String(perIp.retryAfterSec));
      throw new AppError(429, "slow_down", `That's a lot of questions in a few minutes. Please wait about ${Math.ceil(perIp.retryAfterSec / 60)} minute${perIp.retryAfterSec > 60 ? "s" : ""} and ask again. If it's an emergency, call 911.`);
    }
    const social = !parsed.data.shortcut && isGreeting(parsed.data.text);
    const modelLimited = social || sessionModelLimit.take(req.session.id).ok ? null : "you've asked a lot in the last few minutes";
    chatScope(db, caregiverId, patientId, parsed.data.document_ids);
    const args = { db, caregiverId, patientId, documentIds: parsed.data.document_ids, text: parsed.data.text, shortcut: parsed.data.shortcut, mode: parsed.data.mode ?? "text", page: parsed.data.page ?? null, services: app.services ?? {}, modelLimited };
    const wantsStream = String(req.headers.accept ?? "").includes("text/event-stream");
    if (!wantsStream) return handleAssistantMessage(args);

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    let open = true;
    raw.on("close", () => {
      open = false;
    });
    const send = (event, data) => {
      if (open) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => open && raw.write(": keep-alive\n\n"), 15_000);
    try {
      const result = await handleAssistantMessage({
        ...args,
        // Progress only: which step is running. Model text never streams; the answer reaches the
        // browser once, in "done", after checkModelAnswer and redaction.
        onEvent: (e) => {
          if (e.type === "tool_call") send("tool_call", { name: e.name, agent: e.agent ?? null, label: labelFor(e.name) });
          else if (e.type === "tool_result") send("tool_result", { name: e.name, agent: e.agent ?? null, ok: e.ok !== false });
          else if (e.type === "status") send("status", { text: String(e.text ?? "").slice(0, 120) });
        },
      });
      send("done", result);
    } catch (e) {
      if (!(e instanceof AppError)) req.log.error(e);
      send("error", { code: e instanceof AppError ? e.code : "internal", message: e instanceof AppError ? e.message : "Something went wrong. Please try again." });
    } finally {
      clearInterval(heartbeat);
      if (open) raw.end();
    }
  });

  // ------------------------------------------------------------ printable reports
  app.get("/api/patients/:patientId/reports/:reportId", async (req, reply) => {
    assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    const row = db.prepare("SELECT html FROM patient_reports WHERE id = ? AND patient_id = ?").get(req.params.reportId, req.params.patientId);
    if (!row) throw notFound("Report not found");
    reply.headers(HTML_HEADERS);
    return reply.send(row.html);
  });

  app.get("/api/patients/:patientId/incident-reports/:incidentId/print", async (req, reply) => {
    const patient = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    const incident = plain(db.prepare("SELECT * FROM incident_reports WHERE id = ? AND patient_id = ?").get(req.params.incidentId, req.params.patientId));
    if (!incident) throw notFound("Incident report not found");
    const author = incident.caregiver_id ? db.prepare("SELECT name FROM caregivers WHERE id = ?").get(incident.caregiver_id)?.name : null;
    reply.headers(HTML_HEADERS);
    return reply.send(renderIncidentReport(db, patient, incident, author));
  });

  // ------------------------------------------------------------ speech
  app.get("/api/speech/config", async () => app.services.speechStatus ?? speechStatus());

  app.post("/api/speech/transcribe", async (req) => {
    if (!app.services.localTranscribe && speechProvider() !== "google") throw new SpeechNotConfiguredError();
    if (!req.isMultipart()) throw badRequest("Send the recording as multipart/form-data with an 'audio' file field.");
    const file = await req.file();
    if (!file) throw badRequest("No audio file received.");
    const audio = await file.toBuffer();
    if (app.services.localTranscribe) {
      if (file.mimetype !== "audio/wav" || audio.length > 2 * 1024 * 1024) throw badRequest("Record up to 55 seconds of audio.");
      return app.services.localTranscribe(audio);
    }
    const language = typeof file.fields?.language?.value === "string" ? file.fields.language.value : "en-US";
    return transcribe({ audio, mimeType: file.mimetype, languageCode: /^[a-z]{2}-[A-Z]{2}$/.test(language) ? language : "en-US" });
  });

  app.post("/api/speech/synthesize", async (req, reply) => {
    if (!app.services.localSpeak && speechProvider() !== "google") throw new SpeechNotConfiguredError();
    const body = z.object({ text: z.string().min(1).max(5000), language: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/).optional(), rate: z.number().min(0.5).max(1.5).optional() }).safeParse(req.body);
    if (!body.success) throw badRequest("Text to speak is required (up to 5000 characters).");
    if (app.services.localSpeak) {
      reply.header("content-type","audio/wav").header("cache-control","no-store");
      return reply.send(await app.services.localSpeak(body.data.text));
    }
    // Billed per character: a daily budget per account (UTC day, in memory), SAATHI_TTS_CHARS_PER_DAY.
    const day = new Date().toISOString().slice(0, 10);
    const key = `${req.session?.caregiver_id ?? req.ip}|${day}`;
    const limit = Number(process.env.SAATHI_TTS_CHARS_PER_DAY ?? 20000);
    const used = ttsChars.get(key) ?? 0;
    if (used + body.data.text.length > limit) throw new AppError(429, "slow_down", "Spoken replies are paused for today on this account. The text answer is still shown.");
    if (ttsChars.size > 5000) ttsChars.clear();
    ttsChars.set(key, used + body.data.text.length);
    const out = await synthesize({ text: body.data.text, languageCode: body.data.language, speakingRate: body.data.rate });
    reply.header("content-type", out.mimeType).header("cache-control", "no-store");
    return reply.send(out.audio);
  });
}
