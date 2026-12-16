// Today's notes from school and from home, read together: "What did school and I both notice?" and a
// parent's "What changed today, and what do I need to do?". Today's notes are about today only (they
// drop out the next day); lasting guidance lives in preferences. Every quote keeps its own source, and
// a note that isn't there is said to be missing, never filled in.
import { approvedFacts, factLines } from "./guards.js";
import { clock } from "../scheduling/delay.js";

const esc = (s) => String(s ?? "").replace(/[*_`[\]]/g, (c) => `\\${c}`);
const src = (f) => {
  const c = (f.citations ?? []).find((x) => x.document_id);
  return c ? ` _(${esc(c.document_title || c.filename || "document")}${c.page ? `, p. ${c.page}` : ""})_` : "";
};
const SCHOOL = /\b(?:school|teacher|class|classroom|aide)\b/i;
export const fromSchool = fact => SCHOOL.test(fact.from ?? "");
// Topic words for finding what both notes talk about. Keyword matching only; nothing is inferred.
const ENERGY = /\b(?:tired\w*|sleep\w*|slept|awake|naps?|exhausted)\b/i;
const THEMES = [
  ["tiredness or sleep", ENERGY],
  // What he ate, not food instructions ("cut fruit small" is a rule, not something noticed).
  ["eating", /\b(?:ate|eating|lunch|hungry|appetite)\b/i],
  ["mood", /\b(?:laugh\w*|happy|upset|cry\w*|calm\w*|grumpy)\b/i],
  ["his talker", /\b(?:talker|word|words)\b/i],
];
// "Text me rather than call": how to reach the family, which a parent doesn't need read back.
const REACH = /\b(?:text|call)\b/i;

// A dated observation is evidence of what someone noticed, never a live
// assessment. Keep the same pool of observations online and offline.
export function wellbeingNotes(facts, scope) {
  const rank = (f) => {
    if (/\b(?:good day|rough day|great day|mood|cheerful|smil\w*|laugh\w*|happy|upset|calm|sad)\b/i.test(f.text)) return 0;
    if (ENERGY.test(f.text)) return 1;
    return 2;
  };
  return facts.filter(f => f.kind === "today" && !f.status &&
    (scope === "all" || fromSchool(f) === (scope === "school")) &&
    (rank(f) < 2 || THEMES.some(([, re]) => re.test(f.text))))
    .sort((a, b) => rank(a) - rank(b)).slice(0, 8);
}

export function wellbeingAnswer(name, scope, rows) {
  const where = scope === "school" ? " from school" : scope === "home" ? " from home" : "";
  if (!rows.length) {
    const lead = "I don’t have an update" + where + " on how " + esc(name) + " is doing today.";
    return { answer: lead, brief: { lead, lines: [], rest: "" }, citations: [] };
  }
  const quote = f => (SCHOOL.test(f.from ?? "") ? "School" : esc(f.from || "The family")) + " wrote, “" + esc(f.text) + "”";
  const lead = quote(rows[0]);
  const lines = rows.slice(1, 3).map(quote);
  const rest = rows.slice(3).map(quote).join("\n\n");
  return {
    answer: [lead, ...lines, rest].filter(Boolean).join("\n"),
    brief: { lead, lines, rest },
    citations: rows.flatMap(f => f.citations ?? []).filter(c => c.document_id || c.caregiver_log_id),
  };
}

export const isParent = (c) => c.db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(c.caregiverId, c.patientId)?.role === "parent";

/** Today's notes split into school and home, with a label for home ("Mom", or "the family"). */
export function todayNotes(c, { parent = isParent(c) } = {}) {
  const today = approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "today");
  const school = today.filter((f) => SCHOOL.test(f.from ?? ""));
  const allHome = today.filter((f) => !SCHOOL.test(f.from ?? ""));
  const from = [...new Set(allHome.map((f) => f.from).filter(Boolean))];
  const label = from.length === 1 ? from[0] : allHome.length ? "the family" : "home";
  return { school, home: parent ? allHome.filter((f) => !REACH.test(f.text)) : allHome, label };
}

/** The combined first line: what both notes are about, each quote with its source. */
function combined({ school, home, label }) {
  const q = (f) => `"${esc(f.text)}"${src(f)}`;
  const lab = esc(label);
  if (!school.length && !home.length) return { sentence: `There's no note from school today, and no note from ${lab === "home" ? "home" : lab}.`, quotes: [] };
  const pick = (rows) => rows.find((f) => THEMES.some(([, re]) => re.test(f.text))) ?? rows[0];
  if (!school.length) return { sentence: `There's no note from school today.`, quotes: [`${lab}: ${q(pick(home))}`] };
  if (!home.length) return { sentence: `There's no note from home today.`, quotes: [`School: ${q(pick(school))}`] };
  const theme = THEMES.find(([, re]) => school.some((f) => re.test(f.text)) && home.some((f) => re.test(f.text)));
  if (theme) {
    const [name, re] = theme;
    return { sentence: `School and ${lab} both wrote about ${name}.`, quotes: [`School: ${q(school.find((f) => re.test(f.text)))}`, `${lab}: ${q(home.find((f) => re.test(f.text)))}`] };
  }
  const one = THEMES.find(([, re]) => school.some((f) => re.test(f.text)) || home.some((f) => re.test(f.text)));
  if (one) {
    const [name, re] = one;
    const s = school.find((f) => re.test(f.text));
    return s
      ? { sentence: `School wrote about ${name}: ${q(s)}.`, quotes: [`${lab}'s notes today don't mention it.`] }
      : { sentence: `${lab} wrote about ${name}: ${q(home.find((f) => re.test(f.text)))}.`, quotes: [`School's note today doesn't mention it.`] };
  }
  return { sentence: `From school: ${q(school[0])}.`, quotes: [`From ${lab}: ${q(home[0])}.`] };
}

const details = ({ school, home, label }) =>
  [school.length ? `**From school today:**\n${factLines(school)}` : null, home.length ? `**From ${esc(label)} today:**\n${factLines(home)}` : null].filter(Boolean).join("\n\n");
const citationsOf = (n) => [...n.school, ...n.home].flatMap((f) => f.citations ?? []).filter((x) => x.document_id);

/** "What did school and I both notice?": both of today's notes on line 1, each with its source. */
export function schoolHomeAnswer(c) {
  const n = todayNotes(c);
  const { sentence, quotes } = combined(n);
  // One line when the quotes say "no note" or "doesn't mention"; otherwise sentence + quotes together.
  const lead = [sentence, ...quotes].join(" ");
  const rest = details(n);
  return { answer: [lead, rest].filter(Boolean).join("\n\n"), brief: { lead, lines: [], rest }, citations: citationsOf(n) };
}

/** A parent's "What changed today, and what do I need to do?": today's notes and her to-dos. */
export async function parentBriefing(c) {
  const n = todayNotes(c, { parent: true });
  const { sentence, quotes } = combined(n);
  const shift = await c.call("get_shift", {});
  const s = shift.ok ? shift.data : null;
  const todo = s
    ? [...s.deadlines.map((d) => `To do: ${esc(d.title)} by ${clock(d.by)} (not marked done yet).`), ...(s.needs_you.approvals ? [`To do: ${s.needs_you.approvals} change${s.needs_you.approvals === 1 ? "" : "s"} waiting for approval.`] : [])]
    : ["Today's plan couldn't be read just now, please check the Schedule page."];
  const later = s ? s.next.filter((t) => t.start_at > s.now) : [];
  const lines = [todo[0] ?? "Nothing on today's plan is waiting on you.", quotes[0]].filter(Boolean);
  const rest = [
    [...todo.slice(1), ...quotes.slice(1)].join("\n"),
    later.length ? `**Next:** ${later.map((t) => `${clock(t.start_at)} ${esc(t.title)}`).join(" · ")}` : null,
    details(n),
  ]
    .filter((x) => x && x.trim())
    .join("\n\n");
  return { answer: [sentence, ...lines, rest].filter(Boolean).join("\n\n"), brief: { lead: sentence, lines, rest }, citations: citationsOf(n) };
}
