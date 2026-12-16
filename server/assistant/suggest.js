// Questions to offer, built from the child's own schedule, notes and people. Never generic examples:
//   suggestionsFor()   chips on open and after each answer
//   didYouMean()       2-3 closest topics, tasks and notes when nothing answered the message
// Each chip is a question the deterministic routes answer, so tapping one is never a dead end.
import { approvedFacts } from "./guards.js";
import { tasksBetween } from "./records.js";
import { peopleOf } from "./shift-answers.js";
import { normalizeText, addDays } from "../lib/util.js";

/** "Speech therapy video call with Lena Ortiz" -> "speech therapy". */
export function shortTitle(title) {
  let t = String(title ?? "").split(/\s*[(:·,]/)[0].trim();
  // Long titles keep their first part ("Speech therapy video call with Lena Ortiz"); short ones stay whole ("Park with Ruth").
  if (t.split(/\s+/).length > 4) t = t.split(/\s+(?:with|for|at|to|from|-|–|—)\s+/i)[0];
  const words = t.split(/\s+/).slice(0, 4);
  // "speech therapy video" -> "speech therapy": a trailing kind-of-thing word adds nothing to a question.
  while (words.length > 1 && /^(?:video|call|session|appointment|time|visit|routine)$/i.test(words.at(-1))) words.pop();
  const s = words.join(" ");
  return s.charAt(0).toLowerCase() + s.slice(1);
}

function todayTasks(db, patientId, now) {
  return tasksBetween(db, patientId, now.local, `${addDays(now.date, 1)}T00:00`).filter((t) => t.status === "scheduled" && t.category !== "break");
}

function firstNames(db, patientId) {
  return peopleOf(db, patientId)
    .filter((p) => p.kind === "contact")
    .map((p) => p.name.split(/\s+/)[0]);
}

/** Up to four questions about this afternoon, best first. `after` is the intent just answered. */
export function suggestionsFor({ db, patientId, patient, now, after = null, asked = "" }) {
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const out = [];
  const add = (q) => q && !out.includes(q) && normalizeText(q) !== normalizeText(asked) && out.push(q);
  if (after === "next") add("And after that?");
  else add("What's next?");
  const tasks = todayTasks(db, patientId, now);
  const fixed = tasks.find((t) => t.constraint_type === "hard" && t.category !== "medication");
  if (fixed) add(`When is ${shortTitle(fixed.title)}?`);
  // Someone today's plan depends on ("Park with Ruth").
  const people = firstNames(db, patientId);
  const withPerson = tasks.map((t) => people.find((p) => new RegExp(`\\b${p}\\b`, "i").test(t.title))).find(Boolean);
  if (withPerson) add(after === "who_is" ? `What if ${withPerson} can't come?` : `Who is ${withPerson}?`);
  if (after !== "briefing") add("Anything I should know?");
  const facts = approvedFacts(db, patientId, now.date);
  if (facts.some((f) => f.kind === "preference" && /\bcalm/i.test(f.text))) add(`What helps ${name} calm down?`);
  return out.slice(0, 4);
}

const STOP = new Set("what when where which who whom whose why how is are was were can could should would will the a an and or to of in on at for with his her their him he she they it this that does do did have has had be please about any some there here i me my you your".split(" "));
const words = (s) => normalizeText(s).split(/[^a-z]+/).filter((w) => w.length >= 3 && !STOP.has(w));
const stem = (w) => w.replace(/(?:ing|ed|es|s)$/, "");

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** How close a message word is to a topic word: same stem 3, a small typo 2, a shared start 1. */
function closeness(q, t) {
  if (stem(q) === stem(t)) return 3;
  if (q.length >= 4 && t.length >= 4 && editDistance(q, t) <= (Math.min(q.length, t.length) >= 6 ? 2 : 1)) return 2;
  if (q.length >= 4 && t.length >= 4 && (t.startsWith(q.slice(0, 4)) || q.startsWith(t.slice(0, 4)))) return 1;
  return 0;
}

/**
 * Two or three questions closest to what was asked, from today's tasks, the people in the records and
 * the words of the family's notes. Filled up with "What's next?" and "Anything I should know?" so the
 * reply always offers a next step.
 */
export function didYouMean({ db, patientId, patient, now, text }) {
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const qw = words(text).filter((w) => !normalizeText(name).split(/\s+/).includes(w));
  const cands = [];
  for (const t of tasksBetween(db, patientId, `${now.date}T00:00`, `${addDays(now.date, 2)}T00:00`).filter((x) => x.status === "scheduled" && x.category !== "break"))
    cands.push({ q: `When is ${shortTitle(t.title)}?`, words: words(t.title) });
  for (const p of peopleOf(db, patientId)) cands.push({ q: `Who is ${p.name.split(/\s+/)[0]}?`, words: words(`${p.name} ${p.relationship ?? ""}`) });
  for (const f of approvedFacts(db, patientId, now.date).filter((f) => ["preference", "today", "safety"].includes(f.kind))) {
    const ws = words(f.text);
    for (const w of ws.filter((w) => w.length >= 4)) cands.push({ q: `What do the notes say about ${w}?`, words: [w], weak: true });
  }
  const scored = cands
    .map((c) => ({ ...c, score: qw.reduce((s, w) => s + Math.max(0, ...c.words.map((t) => closeness(w, t))), 0) - (c.weak ? 0.5 : 0) }))
    .filter((c) => c.score >= 1)
    .sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of scored) if (!out.includes(c.q) && out.length < 3) out.push(c.q);
  for (const q of ["What's next?", "Anything I should know?", `What helps ${name} calm down?`]) if (out.length < 2 && !out.includes(q)) out.push(q);
  return out.slice(0, 3);
}
