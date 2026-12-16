import { personalQuestion, personalAnswer } from "./personal-question.js";
import { isGreeting, profileTopic } from "./chat-context.js";
import { can } from "../family/permissions.js";
import { badRequest, forbidden } from "../lib/util.js";
import { approvedFacts } from "./guards.js";
import { documentUrl } from "../lib/citations.js";
import { clock } from "../scheduling/delay.js";
import { redactSecrets } from "./guards-extra.js";
import { recordSubject, subjectFacts } from "./note-focus.js";

export function chatScope(db, caregiverId, patientId, ids = []) {
  if (!Array.isArray(ids) || ids.length > 50 || ids.some((id) => typeof id !== "string" || !id || id.length > 100))
    throw badRequest("Choose up to 50 records.");
  const docs = [...new Set(ids)].sort();
  const medical = can(db, caregiverId, patientId, "medical.read");
  const calendar = can(db, caregiverId, patientId, "schedule.read");
  if (docs.length) {
    const exists = db.prepare("SELECT 1 FROM documents WHERE patient_id=? AND id=?");
    if (!medical || !docs.every((id) => exists.get(patientId, id)))
      throw forbidden("The selection changed. Please choose available records again.");
  }
  return { docs, medical, calendar, key: docs.length ? JSON.stringify(docs) : medical && calendar ? "" : `limited:${medical}:${calendar}` };
}

const esc = (s) => String(s).replace(/[*_`[\]]/g, (c) => "\\" + c);
const answer = (lead, lines = [], citations = []) => ({
  answer: [lead, ...lines].join("\n"),
  brief: { lead, lines, rest: "" },
  citations,
  provider: "rules",
  tool_trace: [{ name: "records:scope", ok: true, summary: "Checked only the available sources" }],
});

// Selected-file chat is read-only. Quote original verified source lines so a consolidated
// fact with multiple sources cannot introduce details from outside the selection.
export function scopedAnswer({ db, patientId, scope, now, name, text, prior }) {
  if (!scope.medical) {
    const at = text.match(/\b(?:at|around|by)\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i);
    if (!scope.calendar || (!at && !/\b(next|plan|schedule|today|tonight|this (?:afternoon|evening)|what time|when|doing|up to|happening|dinner|bath|park|bus|speech)\b/i.test(text)))
      return answer("I can only help with information shared with you. Check access with a parent.");
    const tasks = db
      .prepare(
        "SELECT title,category,start_at FROM tasks WHERE patient_id=? AND status='scheduled' AND start_at>=? AND start_at LIKE ? ORDER BY start_at LIMIT 3",
      )
      .all(patientId, now.local, now.date + "%");
    // "What is he doing at 4:30?": the item that covers that time today (a bare 1-7 means PM).
    if (at) {
      let h = Number(at[1]);
      if (at[3] ? /^p/i.test(at[3]) && h < 12 : h >= 1 && h < 8) h += 12;
      const t = `${now.date}T${String(h).padStart(2, "0")}:${at[2] ?? "00"}`;
      const day = db
        .prepare("SELECT title,category,start_at,duration_minutes FROM tasks WHERE patient_id=? AND status IN ('scheduled','completed') AND start_at LIKE ? ORDER BY start_at")
        .all(patientId, now.date + "%");
      const end = (x) => new Date(Date.parse(`${x.start_at}:00Z`) + (x.duration_minutes || 30) * 60000).toISOString().slice(0, 16);
      const hit = day.filter((x) => x.start_at <= t && end(x) > t);
      tasks.splice(0, tasks.length, ...(hit.length ? hit : day.filter((x) => x.start_at > t).slice(0, 1)));
    }
    return answer(
      "From the shared calendar",
      tasks.map(
        (t) =>
          clock(t.start_at) +
          " · " +
          (["medication", "therapy", "monitoring", "appointment"].includes(t.category) ? "Care reminder" : esc(t.title)),
      ),
    );
  }
  if (isGreeting(text)) return answer("Hi, I’m Saathi. I can look through the records you’ve selected.", ["Try “Summarize these records” or ask about a specific detail."]);
  const selected = scope.docs;
  const all = approvedFacts(db, patientId, now.date);
  const rows = all.flatMap((f) =>
    f.citations
      .filter(
        (c) =>
          c.verified &&
          c.document_id &&
          c.quote &&
          !redactSecrets(c.quote).flags.length &&
          (!selected.length || selected.includes(c.document_id)),
      )
      .map((c) => ({ kind: f.kind, category: f.category, text: c.quote, citations: [c], status: f.status })),
  );
  const q = /^(?:where does (?:it|that) say|show (?:the |me the )?source|which (?:file|page|record))/i.test(text)
    ? prior.filter((m) => m.role === "user").at(-1)?.text || text
    : text;
  const question = personalQuestion(q, [name], prior.filter(m => m.role === "assistant").at(-1)?.display?.frame);
  if (question) {
    const {brief, citations, frameSlots} = personalAnswer(question, rows, name);
    return {...answer(brief.lead, brief.lines, citations), frame: {intent: "personal_question", slots: frameSlots || {}}};
  }
  const hits = profileTopic(q,[name]) === "overview" ? rows.slice(0,3) : subjectFacts(q,rows,name,4);
  if (!hits.length && !recordSubject(q,name) && /\b(?:summari[sz]e|summary|overview|key points|what.*(?:record|note|file|say))\b/i.test(q))
    hits.push(...rows.slice(0,3));
  if (!hits.length) return answer("I couldn’t verify that in these records.", ["Try searching their passages or change the selection."]);
  const sources = [...new Map(hits.map((h) => [h.citations[0].quote, h])).values()].slice(0, 3);
  const citations = sources.map((h) => h.citations[0]).map((c) => ({ ...c, url: documentUrl(c.document_id, c.page) }));
  const caution =
    sources.some((h) => ["conflict", "needs_review"].includes(h.status)) ||
    /\b(?:give|dose|eat|safe|allerg\w*|medicine|can he|can she)\b/i.test(text);
  const quotes = citations.map((c) => `“${esc(c.quote)}” _(${esc(c.document_title || c.filename)}, p. ${c.page || 1})_`);
  const lead = caution ? "These excerpts alone can’t confirm a care decision. Check with the family." : quotes.shift();
  return answer(lead, quotes, citations);
}
