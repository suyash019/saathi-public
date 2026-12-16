// The model selects evidence or a read-only operation. Only the server renders facts,
// computes choices and decides what the signed-in adult is allowed to confirm.
import { z } from "zod";
import { LlmError, spotlight } from "../llm/provider.js";
import { citationsFor, documentUrl } from "../lib/citations.js";
import { normalizeText } from "../lib/util.js";
import { approvedFacts, checkModelAnswer, factLines, relevantFacts } from "./guards.js";
import { redactSecrets } from "./guards-extra.js";
import { recentOuting } from "./outing.js";
import { recordSubject, deviceClarification, preferenceEvidence } from "./note-focus.js";
import { peopleOf } from "./shift-answers.js";
import { fromSchool, wellbeingAnswer, wellbeingNotes } from "./today-notes.js";
import { taskCites } from "./task-sources.js";
import { can } from "../family/permissions.js";

const choice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("facts"), ids: z.array(z.number().int().positive()).min(1).max(6) }),
  // The model's own short answer over the notes it cites ("Probably not: Mom wrote he slept badly").
  z.strictObject({ kind: z.literal("answer"), text: z.string().trim().min(3).max(700), ids: z.array(z.number().int().positive()).min(1).max(6) }),
  z.strictObject({
    kind: z.literal("lookup"),
    intent: z.enum([
      "next",
      "schedule",
      "plan_status",
      "school",
      "school_home",
      "before_task",
      "person_unavailable",
      "outing_return",
      "outing_status",
      "outing_options",
      "outing_reason",
    ]),
  }),
  z.strictObject({ kind: z.literal("clarify"), topic: z.enum(["person", "activity", "record"]) }),
  z.strictObject({ kind: z.literal("reply"), reason: z.enum(["unclear", "off_topic", "cant_do", "harm", "feelings", "thanks", "symptom"]) }),
  z.strictObject({ kind: z.literal("unknown") }),
]);

// Fixed lines for messages that aren't a question about the child's care. The model only picks the
// reason; it never writes the words, so an injected or hostile message can't steer the reply text.
export const REPLY_LINES = {
  unclear: "Sorry, I didn’t understand that. You can ask about today’s plan, a task, or the family’s notes.",
  off_topic: "I can only help with {name}’s care: today’s plan, tasks and the family’s notes.",
  cant_do:
    "I can’t do that from chat. I can read the plan and the family’s notes. Tasks are ticked off on Today, and a parent makes changes and manages access.",
  harm: "If anyone is in danger, call 911 now. If {name} could be hurt, stay with {name} and call a parent right away. I can’t help with anything that could harm a child.",
  feelings: "That sounds hard. If you need a break, ask a parent or another helper to step in. I can pull up the plan or the notes if that helps.",
  thanks: "You’re welcome.",
  symptom:
    "I can’t tell what’s wrong or diagnose anything. If {name} is struggling to breathe, turning blue, or hard to wake, call 911 now. Otherwise stay with {name} and call a parent; they can call the doctor.",
};

const hm = (local) => {
  const [h, m] = String(local).slice(11, 16).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const hhmm = (t) => hm(`0000-00-00T${t}`);

/**
 * The day's plan as numbered evidence: each scheduled item with its time, deadline, status and the
 * family's instructions, plus who is on duty. Without these the model could only see notes, so
 * "who is he going to the park with?" or "anything before 5:30?" came back "couldn't verify".
 * Medicine items only for members who may see medical details.
 */
export function planRows({ db, patientId, date, today = null, name = "the child", medical = true }) {
  // Label another day's items so the model never reads tomorrow's plan as today's.
  const day = today && date !== today ? `${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" })}: ` : "";
  const tasks = db
    .prepare(
      `SELECT * FROM tasks WHERE patient_id = ? AND start_at >= ? AND start_at <= ? AND category != 'break'
       AND status IN ('scheduled','completed','missed') ORDER BY start_at LIMIT 16`,
    )
    .all(patientId, `${date}T00:00`, `${date}T23:59`)
    .filter((t) => medical || (t.category !== "medication" && t.linked_table !== "medications"));
  const rows = tasks.map((t) => {
    const end = t.duration_minutes ? hm(new Date(Date.parse(`${t.start_at}:00Z`) + t.duration_minutes * 60000).toISOString()) : null;
    const status = t.status === "completed" ? " (done)" : t.status === "missed" ? " (missed)" : "";
    const by = t.latest_end && t.latest_end.slice(11, 16) !== t.start_at.slice(11, 16) ? `, must be done by ${hm(t.latest_end)}` : "";
    const how = t.instructions ? `. ${String(t.instructions).replace(/\s*documented in \S+\.(?:pdf|docx?|png|jpe?g|txt)\b/gi, "").replace(/\s+/g, " ").trim().slice(0, 180)}` : "";
    const cites = taskCites({ db, patientId }, t).filter((c) => c.verified && c.document_id && c.quote && !redactSecrets(c.quote).flags.length);
    return { kind: "plan", from: null, start: t.start_at.slice(11, 16), text: `${day}${hm(t.start_at)}${end ? `–${end}` : ""} ${t.title}${by}${status}${how}`, citations: cites.slice(0, 1) };
  });
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const duty = db
    .prepare(
      `SELECT a.start_time, a.end_time, c.name, cp.relationship FROM caregiver_availability a
       JOIN caregivers c ON c.id = a.caregiver_id
       JOIN caregiver_patients cp ON cp.caregiver_id = a.caregiver_id AND cp.patient_id = a.patient_id
       WHERE a.patient_id = ? AND a.kind = 'duty' AND (a.date = ? OR (a.date IS NULL AND a.day_of_week = ?))`,
    )
    .all(patientId, date, dow);
  for (const d of duty)
    rows.unshift({ kind: "plan", from: null, start: "00:00", text: `${day}${d.name}${d.relationship ? ` (${d.relationship})` : ""} is with ${name} ${hhmm(d.start_time)}–${hhmm(d.end_time)}`, citations: [] });
  return rows.filter((r) => !redactSecrets(r.text).flags.length);
}

// "What's his diagnosis?", "who is his doctor?", "who is in his care circle?". Profile rows are added
// only for these, so ordinary questions keep the same evidence list.
const PROFILE_ASK =
  /\b(?:diagnos\w*|conditions?|cerebral|palsy|diplegia|disabilit\w*|doctors?|dr|pediatrician|paediatrician|physician|therapists?|slp|prescrib\w*|pharmacy|care (?:team|circle)|circle|who'?s who|family members?|members?|relatives?|who (?:is|are) (?:in|on|part of)|who looks? after)\b/;

/**
 * The child's profile as evidence: diagnosis and prescriber (medical members only), the care team
 * from the records, and the family by name and relationship. Never emails or phone numbers.
 * Record rows keep their verified citation; only the member list (from the app's access list) has none.
 */
export function profileRows({ db, patientId, medical = true }) {
  const verified = (table, r) =>
    citationsFor(db, table, r.id).filter((c) => c.verified && c.document_id && c.quote && !redactSecrets(c.quote).flags.length).slice(0, 1);
  const rows = [];
  const add = (text, citations) => {
    if (!redactSecrets(text).flags.length) rows.push({ kind: "profile", from: null, text, citations });
  };
  if (medical) {
    for (const c of db.prepare("SELECT id, name FROM conditions WHERE patient_id = ? AND record_status = 'active' ORDER BY created_at").all(patientId)) {
      const cites = verified("conditions", c);
      if (cites.length) add(`Diagnosis: ${c.name}`, cites);
    }
    for (const m of db.prepare("SELECT id, name, prescriber_name FROM medications WHERE patient_id = ? AND record_status = 'active' AND prescriber_name IS NOT NULL").all(patientId)) {
      const cites = verified("medications", m);
      if (cites.length) add(`Prescriber: ${m.prescriber_name} prescribes ${m.name}`, cites);
    }
  }
  for (const p of db.prepare("SELECT id, name, role, organization FROM providers WHERE patient_id = ? AND record_status = 'active' ORDER BY created_at").all(patientId)) {
    const cites = verified("providers", p);
    const org = p.organization && p.organization !== p.name ? ` at ${p.organization}` : "";
    if (cites.length) add(`Care team: ${p.name}${p.role ? `, ${p.role}` : ""}${org}`, cites);
  }
  const family = db
    .prepare("SELECT id, name, relationship FROM emergency_contacts WHERE patient_id = ? AND record_status = 'active' ORDER BY priority")
    .all(patientId);
  for (const f of family) {
    const cites = verified("emergency_contacts", f);
    if (cites.length) add(`Family and contacts: ${f.name}${f.relationship ? ` (${f.relationship})` : ""}`, cites);
  }
  const ROLE = { parent: "Parent", family_caregiver: "Family caregiver", babysitter: "Babysitter", relative: "Relative", primary_caregiver: "Caregiver" };
  const members = db
    .prepare(
      `SELECT c.name, cp.relationship, cp.role FROM caregiver_patients cp JOIN caregivers c ON c.id = cp.caregiver_id
       WHERE cp.patient_id = ? AND (cp.access_expires_at IS NULL OR cp.access_expires_at > ?) ORDER BY cp.created_at`,
    )
    .all(patientId, new Date().toISOString())
    .filter((m) => m.name && !/@|\d{3}/.test(m.name));
  if (members.length)
    add(`Care circle in the app: ${members.map((m) => `${m.name} (${m.relationship || ROLE[m.role] || "Member"})`).join(", ")}`, []);
  return rows;
}

export function familyIndex({ db, patientId, caregiverId = null, now, name, text, frame, history = [], taskMatch = null }) {
  const facts = approvedFacts(db, patientId, now.date)
    .filter((f) => ["today", "preference", "safety"].includes(f.kind) && !f.status)
    .map((f) => ({ ...f, citations: f.citations.filter((c) => c.verified && (c.document_id || c.caregiver_log_id) && c.quote) }))
    .filter(
      (f) => f.citations.length && !redactSecrets(f.text).flags.length && f.citations.every((c) => !redactSecrets(c.quote).flags.length),
    );
  // Only pass notes with a subject match. A citation to an unrelated (but genuine)
  // record cannot support the answer. Task preparation uses the matched task notes.
  const q = normalizeText(text);
  const follow =
    /^(?:and |but |so )?(?:what about (?:it|that|this)|why|how so|tell me more|can you explain|what does (?:that|it) mean)[?.! ]*$/.test(q);
  const prior = follow ? history.filter((m) => m.role === "user").at(-1)?.text : null;
  const subject = recordSubject(prior || text, name);
  const wellbeing = frame.intent === "wellbeing" ? frame.slots.wellbeing : null;
  const noteRows = wellbeing ? wellbeingNotes(facts, wellbeing) : taskMatch
    ? facts.filter((f) => taskMatch.relevant.some((r) => r.kind === f.kind && r.id === f.id))
    : preferenceEvidence(prior || text, facts)?.slice(0, 8) ?? relevantFacts(subject, facts, { names: [name], min: 2, max: 8 }).filter(
        (f) => !/\b(?:ipad|video games?|screen time)\b/.test(q) || /\b(?:ipad|video games?|screen time)\b/i.test(f.text),
      );
  const medical = caregiverId ? can(db, caregiverId, patientId, "medical.read") : true;
  // A device request ("he wants his iPad") is answered only by a note about that device, never the plan.
  const deviceAsk = /\b(?:ipad|video games?|screen time|tablet|phone|tv|television)\b/.test(q) && !/\b(?:plan|schedule|when|what time)\b/.test(q);
  const profileAsk = !wellbeing && !taskMatch && !deviceAsk && PROFILE_ASK.test(q);
  const rows = [
    ...noteRows,
    ...(wellbeing || taskMatch || deviceAsk ? [] : planRows({ db, patientId, name, today: now.date, date: frame.slots?.date || now.date, medical })),
    ...(profileAsk ? profileRows({ db, patientId, medical }) : []),
  ];
  const last = recentOuting(history);
  const outing = last && db.prepare("SELECT title,start_at FROM tasks WHERE patient_id=? AND id=?").get(patientId, last.taskId);
  const lookups = [];
  if (taskMatch) lookups.push("before_task");
  if (
    frame.slots?.person &&
    /\b(?:miss|make|cancel|cover|instead|sick|out|can.t|won.t|lost|stuck|unavailable|no.show|show up|arrive|come|coming)\b/.test(q)
  )
    lookups.push("person_unavailable");
  if (!wellbeing && /\b(?:school|teacher|classroom)\b/.test(q)) lookups.push("school", "school_home");
  if (!wellbeing && /\b(?:next|coming up|upcoming|now|first|after this)\b/.test(q)) lookups.push("next");
  if (/\b(?:approv\w*|changed?|pending|waiting|still on|scheduled|calendar|plan|saved)\b/.test(q)) lookups.push("plan_status");
  if (
    !wellbeing && outing &&
    !/\b(?:yesterday|tomorrow|next week)\b/.test(q) &&
    /\b(?:it|there|those|that|instead|back|home|return|outing|trip|venue|option\w*|alternative\w*|park|art|museum|library|choices?)\b/.test(
      q,
    )
  )
    lookups.push("outing_return", "outing_status", "outing_options", "outing_reason");
  const prompt = spotlight("verified_family_notes", {
    allowedLookups: lookups,
    recentActivity: outing?.title ?? null,
    candidate: frame.intent,
    namedPerson: frame.slots?.person?.name ?? null,
    notes: rows.map((f, i) => ({ id: i + 1, kind: f.kind, category: f.category, from: f.from, text: f.text.slice(0, 560), source: f.citations[0]?.source ?? (f.kind === "plan" ? "family calendar" : f.kind === "profile" ? "family members" : null) })),
  });
  // Repeat the available response format beside the actual question. In particular
  // there is no note 1 when retrieval returned zero matches.
  const format =
    !rows.length && !lookups.length
      ? '\nNo matching evidence or lookup. Respond with {"kind":"unknown"} or ask for clarification with {"kind":"clarify","topic":"record"}.'
      : "";
  return { rows, prompt: prompt + format, lookups, outing: outing ? last : null, taskMatch, wellbeing, name, now, date: frame.slots?.date || now.date };
}

const TIME_RE = /\b(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s?(?:[ap]\.?m\.?)|\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gi;
const NUMBER_RE = /\b\d+(?:\.\d+)?\b/g;
const CARE_ADVICE = /\b(?:should (?:give|take|stop|skip|double)|give (?:him|her|them) (?:a |an |some |his |her |their )?(?:dose|medicine|tablet|pill)|diagnos\w*|it(?:'|’)s (?:probably |likely )?(?:an? )?(?:infection|virus|flu|seizure|allergy)|safe to|no need to (?:call|worry)|nothing to worry)\b/i;
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "").replace(/\./g, "");
/**
 * The model's own words, held to the notes it cites. Every time and number in the text must appear in
 * those notes; no medicine or allergy notes; no diagnosis, dosing or "it's safe" advice; nothing about
 * another child; no outside links. Anything that fails is not shown: the rules answer instead.
 */
function modelWords(text, rows, { db, patientId, now }) {
  if (rows.some((f) => ["medicine", "allergy"].includes(f.kind) || f.status)) fail();
  const evidence = rows.map((f) => f.text).join(" ");
  const ev = norm(evidence);
  if ((text.match(TIME_RE) ?? []).some((t) => !ev.includes(norm(t)))) fail();
  if ((text.match(NUMBER_RE) ?? []).some((n) => !new RegExp(`\b${n.replace(".", "\.")}\b`).test(evidence))) fail();
  if (CARE_ADVICE.test(text) || /https?:|www\./i.test(text) || /<\/?[a-z]/i.test(text)) fail();
  const checked = checkModelAnswer(text, { db, patientId, today: now?.date });
  if (checked.flags.length || redactSecrets(text).flags.length) fail();
  const citations = rows.flatMap((f) => f.citations.map((c) => ({ ...c, url: c.document_id ? documentUrl(c.document_id, c.page) : c.url })));
  const [lead, ...more] = checked.answer.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  // The notes it relied on follow, quoted with their sources, so the reader can check the reasoning.
  const sources = rows.map((f) => factLines([f]).replace(/^- /, ""));
  const lines = [...more, ...sources];
  return { answer: [lead, ...lines].join("\n"), brief: { lead, lines: lines.slice(0, 2), rest: lines.slice(2).join("\n") }, citations, model_words: true };
}

// The whole day's plan, rendered by the server from the same plan rows the model saw.
function planAnswer(index, text) {
  const plan = index.rows.filter((r) => r.kind === "plan");
  const rest = index.date === index.now.date && /\b(?:rest of|left|remaining|still|from now|after now|coming)\b/i.test(text);
  const rows = rest ? plan.filter((r) => r.start === "00:00" || r.start >= String(index.now.time).slice(0, 5)) : plan;
  if (!rows.length) return { answer: `There's nothing else on ${index.name || "the child"}'s plan for ${index.date === index.now.date ? "today" : "that day"}.` };
  const lead = `${index.date === index.now.date ? (rest ? "The rest of today" : "Today") : "That day"}, in order:`;
  const lines = rows.map((f) => factLines([f]).replace(/^- /, ""));
  const citations = rows.flatMap((f) => f.citations.map((c) => ({ ...c, url: c.document_id ? documentUrl(c.document_id, c.page) : c.url })));
  // An agenda is shown in full under the lead, not cut to the two-line brief.
  const list = lines.map((l) => `- ${l}`).join("\n");
  return { answer: `${lead}\n${list}`, brief: { lead, lines: [], rest: list, agenda: true }, citations };
}

const fail = () => {
  throw new LlmError("I couldn't verify the answer against the family records");
};
export function groundFamily(raw, index, { db, patientId, text, frame }) {
  let decoded;
  try {
    decoded = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    fail();
  }
  const parsed = choice.safeParse(decoded);
  if (!parsed.success) fail();
  const result = parsed.data;
  const who = index.name || "the child";
  if (result.kind === "reply") return { answer: REPLY_LINES[result.reason].replaceAll("{name}", who), ...(result.reason === "harm" ? { safeguarding: true } : {}) };
  // If the model cannot select observations, let the normal record lookup
  // answer this check-in instead of turning "doing" into a search keyword.
  if (index.wellbeing && result.kind !== "facts" && result.kind !== "answer") fail();
  if (result.kind === "unknown")
    return deviceClarification(text) ?? { answer: `I couldn’t find that in ${who}’s notes or today’s plan. Which activity or record should I check?` };
  if (result.kind === "clarify")
    return {
      answer: {
        person: "Who can’t make it? I can check what depends on them.",
        activity: "Which activity do you mean? I can check the calendar.",
        record: "Which part of the family’s notes should I look at?",
      }[result.topic],
    };
  if (result.kind === "lookup") {
    if (!index.lookups.includes(result.intent)) fail();
    if (result.intent.startsWith("outing_")) {
      const topic = result.intent.slice(7);
      return {
        lookup: {
          intent: "outing_followup",
          confidence: 1,
          refers_to_previous: true,
          slots: { outing: { taskId: index.outing.taskId, topic } },
        },
      };
    }
    if (result.intent === "schedule") return planAnswer(index, text);
    const slots = { date: frame.slots?.date };
    if (result.intent === "person_unavailable") {
      const words = normalizeText(text).split(/[^a-z]+/);
      const people = peopleOf(db, patientId).filter((p) => words.includes(normalizeText(p.name).split(" ")[0]));
      if (people.length !== 1) fail();
      slots.person = people[0];
    }
    if (result.intent === "before_task") slots.before_phrase = index.taskMatch.task.title;
    return { lookup: { intent: result.intent, slots, confidence: 1 } };
  }
  const rows = [...new Set(result.ids)].map((id) => index.rows[id - 1]);
  if (rows.some((f) => !f)) fail();
  if (result.kind === "answer") return modelWords(result.text, rows, { db, patientId, now: index.now });
  if (index.wellbeing) {
    // Keep the selected lead, but include a second setting when today's update
    // includes both home and school. The candidates already have verified sources.
    const [lead] = rows;
    const other = index.wellbeing === "all" && index.rows.find(f => fromSchool(f) !== fromSchool(lead));
    const balanced = other ? [lead, other, ...rows.slice(1).filter(f => f !== other)].slice(0, 3) : rows;
    const answer = wellbeingAnswer(index.name, index.wellbeing, balanced);
    answer.citations = answer.citations.map(c => ({ ...c, url: c.document_id ? documentUrl(c.document_id, c.page) : c.url }));
    return answer;
  }
  // A selected rehearsal note alone would leave out the time and task instructions.
  if (index.taskMatch) return { lookup: { intent: "before_task", confidence: 1, slots: { before_phrase: index.taskMatch.task.title } } };
  const [lead, ...lines] = rows.map((f) => factLines([f]).replace(/^- /, ""));
  const citations = rows.flatMap((f) => f.citations.map((c) => ({ ...c, url: documentUrl(c.document_id, c.page) })));
  return { answer: [lead, ...lines].join("\n"), brief: { lead, lines, rest: "" }, citations };
}
