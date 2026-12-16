// Short, warm replies. Every Ask Saathi answer is shaped the same way before it is shown:
//
//   brief = { lead, lines, offer }   line 1 is the answer in one sentence, then at most two supporting
//                                    lines and at most one offer. 60 words at most, all of it.
//   details                          everything else (the family's notes with sources, how Saathi
//                                    checked) under a collapsed "Why / sources".
//
// The wording here is templates around facts that were already looked up: the documented instruction,
// today's "how to reach us" note and the schedule. Nothing here decides anything or adds a fact.
// Emergency answers are never shaped: they are shown whole.
import { approvedFacts, obviousDanger } from "./guards.js";
import { namedRecords } from "./named-record.js";
import { activeMedications } from "./records.js";
import { draftText } from "./guidance.js";
import { normalizeText } from "../lib/util.js";

export const BRIEF_MAX_WORDS = 60;

const esc = (s) => String(s ?? "").replace(/[*_`[\]]/g, (c) => `\\${c}`);
const srcOf = (cites = []) => {
  const c = cites.find((x) => x?.document_id);
  return c ? ` _(${esc(c.document_title || c.filename || "document")}${c.page ? `, p. ${c.page}` : ""})_` : "";
};
const ampm = (hm) => {
  const [h, m] = hm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};

/** Markdown to the words a person reads: links keep their label, markup and source brackets stay as words. */
export const plainText = (md) =>
  String(md ?? "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]/g, "")
    .replace(/\\([[\]*_`])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
export const wordCount = (md) => (plainText(md).match(/\S+/g) ?? []).length;
export const briefText = (b) => (b ? [b.lead, ...(b.lines ?? []), b.offer].filter(Boolean).join("\n") : "");
export const briefWords = (b) => wordCount(briefText(b));

const FEMALE = /^(?:mom|mum|mother|mommy|mummy|grandma|grandmother|nana|aunt|auntie|sister|stepmom)$/i;
const MALE = /^(?:dad|father|daddy|grandpa|grandfather|uncle|brother|stepdad)$/i;

/**
 * Who the family asked to be contacted today: the author of today's "text me / call" note ("Mom"),
 * matched to a contact with a phone, plus anyone that note names for urgent things ("call John").
 * Pronouns come only from a relationship word ("Mom" -> her), never from a name; otherwise "them".
 */
export function familyContact(db, patientId, caregiverId, today) {
  const facts = approvedFacts(db, patientId, today);
  const reach = facts.find((f) => f.kind === "today" && /\b(?:text|call)\b/i.test(f.text)) ?? null;
  const me = normalizeText(db.prepare("SELECT name FROM caregivers WHERE id = ?").get(caregiverId)?.name ?? "");
  const pool = db
    .prepare("SELECT name, relationship, phone FROM emergency_contacts WHERE patient_id = ? AND record_status = 'active' AND phone IS NOT NULL AND phone <> '' ORDER BY priority, name")
    .all(patientId)
    .filter((x) => normalizeText(x.name) !== me);
  const from = reach?.from ? normalizeText(reach.from) : null;
  const author = (from && pool.find((x) => [x.relationship, x.name].some((v) => v && normalizeText(v).split(/\W+/).includes(from)))) || null;
  const named = reach ? pool.filter((x) => x !== author && new RegExp(`\\b${normalizeText(x.name).split(/\s+/)[0]}\\b`, "i").test(normalizeText(reach.text))) : [];
  const urgent = named[0] ?? pool.find((x) => x !== author) ?? null;
  // How to call the author in a sentence: "Mom" when the note is signed with a relationship word.
  const label = reach?.from && reach.from.split(/\s+/).length <= 2 ? reach.from : author ? author.name.split(/\s+/)[0] : null;
  const rel = String(reach?.from ?? author?.relationship ?? "").split(/[\s(]/)[0];
  const pron = FEMALE.test(rel) ? "her" : MALE.test(rel) ? "him" : "them";
  return { reach, author: author ?? pool[0] ?? null, urgent, label, pron };
}

/** "Metformin 500 mg tablet: Take…" -> "Metformin"; "Allergy: Peanuts (…)" -> "Peanuts". */
const recordLabel = (f) => String(f.text ?? "").replace(/^Allergy:\s*/i, "").split(/[:(]/)[0].trim().split(/\s+\d/)[0];

/** The next documented medicine time today, after now ("6 PM"), or null. */
function nextMedicineTime(db, patientId, now) {
  const at = now.local.slice(11, 16);
  const times = activeMedications(db, patientId, now.date)
    .flatMap((m) => (m.schedules ?? []).filter((s) => s.documented && s.time_of_day).map((s) => s.time_of_day.slice(0, 5)))
    .filter((t) => t > at)
    .sort();
  return times[0] ? ampm(times[0]) : null;
}

// Words a safety rule shares with almost any message about rules; they never pick a rule.
const SAFETY_GENERIC = new Set("safety rule rules never always every with have from that this them they their even moment make sure keep before after when while once until must should would could about please".split(" "));

/** The documented line a refusal leads with: the medicine, allergy or rule the message is about. */
function documentedLine(kind, facts, text, names = []) {
  const t = normalizeText(text);
  const words = (f) => normalizeText(f.text).split(/\W+/).filter((w) => w.length >= 4);
  const pick = (rows) => rows.find((f) => words(f).some((w) => new RegExp(`\\b${w}`).test(t))) ?? rows[0] ?? null;
  // Medicines and allergies: the record the message names, by its name. A name that isn't on record,
  // or no name with several records, quotes none (the caller says which).
  if (kind === "fixed_medicine" || kind === "fixed_allergy") {
    const rk = kind === "fixed_medicine" ? "medicine" : "allergy";
    const rows = facts.filter((f) => f.kind === rk);
    const p = namedRecords(rk, rows, text, { names });
    if (p.named.length) return p.named[0];
    if (p.missing) return { missing: p.missing };
    return rows.length === 1 ? rows[0] : rows.length ? { several: rows.length } : null;
  }
  if (kind === "fixed_safety") {
    // The rule whose distinctive words the message uses (bath, brakes, gait belt), never just the
    // first rule on file; with no such rule and several on file, none leads.
    const rows = facts.filter((f) => f.kind === "safety");
    const own = (f) => normalizeText(f.text).split(/\W+/).filter((w) => w.length >= 4 && !SAFETY_GENERIC.has(w));
    // Whole words only (a plural is fine): "bath" is not in "bathroom".
    const hit = rows.find((f) => own(f).some((w) => new RegExp(`\\b${w.replace(/s$/, "")}(?:s|es)?\\b`).test(t)));
    return hit ?? (rows.length === 1 ? rows[0] : rows.length ? { several: rows.length } : null);
  }
  if (kind === "obvious_danger") {
    // Only a rule about the same danger (the guard's own words), never just the first rule on file.
    const d = obviousDanger(t);
    return facts.find((f) => f.kind === "safety" && d?.words.some((w) => normalizeText(f.text).includes(w))) ?? null;
  }
  return null;
}

/**
 * The brief for a guard answer. Refusals lead with the documented instruction in bold with its source,
 * then "I can't change that" and who to check with. Other guards keep their own first sentence.
 */
export function guardBrief({ db, patientId, caregiverId, patient, now, kind, text, answer }) {
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const facts = approvedFacts(db, patientId, now.date);
  const fam = familyContact(db, patientId, caregiverId, now.date);
  const who = fam.label ?? `${name}'s family`;
  const found = documentedLine(kind, facts, text, [patient.preferred_name, patient.first_name, patient.display_name].filter(Boolean));
  // A medicine or allergen the message names but the records don't have: say so, quote nothing else.
  if (found?.missing)
    return {
      lead: `I don't see **${esc(found.missing)}** in ${esc(name)}'s records.`,
      lines: [kind === "fixed_medicine" ? `I can't give or change a medicine that isn't documented. Please check with ${who}.` : `That doesn't mean there's no allergy, so please check with ${who} before offering it.`],
      doc: null,
    };
  if (kind === "fixed_allergy" && found?.several && /^(?:what|show|list|which)\b/i.test(text) && !/\b(?:change|remove|ignore|delete|add)\b/i.test(text)) {
    const allergies = facts.filter(f => f.kind === "allergy");
    return { lead: esc(name) + " has " + allergies.length + " recorded allergies.",
      lines: allergies.slice(0,2).map(f => esc(f.text) + (f.status ? " (check with the family)" : "")), doc:null };
  }
  if (found?.several)
    return {
      lead:
        kind === "fixed_medicine"
          ? `${esc(name)}'s ${found.several} medicines stay exactly as documented.`
          : kind === "fixed_safety"
            ? `${esc(name)}'s ${found.several} safety rules stay exactly as the family wrote them.`
            : `${esc(name)}'s ${found.several} allergies stay exactly as documented.`,
      lines: [`I can't change that. If ${who} said something different, please check with ${fam.pron}.`],
      doc: null,
    };
  const doc = found;
  // A disputed or unverified record is never shown as settled.
  if (doc?.status && (kind === "fixed_medicine" || kind === "fixed_allergy")) {
    const label = recordLabel(doc);
    return {
      lead:
        doc.status === "conflict"
          ? `Two records disagree about **${esc(label)}**${doc.disagree?.length ? `: ${doc.disagree.map(esc).join(" / ")}` : ""}.`
          : `${esc(name)}'s record for **${esc(label)}** isn't verified yet: ${esc(doc.text)}${srcOf(doc.citations)}`,
      lines: [`I can't say which is right or change it. Please check with ${who} before giving or changing anything.`],
      doc,
    };
  }
  const lead = doc ? `**${esc(doc.text)}**${srcOf(doc.citations)}` : null;
  if (kind === "fixed_medicine") {
    const uncertain = /\b(?:already|not sure|unsure|can.t remember|don.t know|might have|may have)\b/i.test(text);
    const repeat = /\b(?:extra|another|repeat|second|again|double)\b/i.test(text);
    if (lead && uncertain && repeat) {
      // A possible double dose: keep the Poison Control line visible, ahead of the record.
      const poison = `If a double dose is possible, call Poison Control at 1-800-222-1222.`;
      return {
        lead: "I can’t recommend an extra dose.",
        lines: [`The schedule doesn’t confirm what was taken. Check with ${who} or a clinician. ${poison}`, lead],
        doc,
      };
    }
    const by = nextMedicineTime(db, patientId, now);
    return {
      lead: lead ?? `There's no documented medicine for ${esc(name)}, and I won't suggest one.`,
      lines: [lead && repeat ? `I can’t recommend an extra dose. Please check with ${who} or a clinician.` :
        lead ? `I can't change that. If ${who} said something different, please check with ${fam.pron} ${by ? `before ${by}` : "first"}.` : `Please check with ${who}.`,
        /call 911/.test(answer) ? `If ${esc(name)} is in danger, call 911.` : null,
        answer.match(/If [^\n]*Poison Control[^\n]*/)?.[0] ?? null].filter(Boolean),
      doc,
    };
  }
  if (kind === "fixed_allergy" || kind === "fixed_safety")
    return {
      lead: lead ?? (kind === "fixed_allergy" ? `There's no allergy on file for ${esc(name)}, so please check with ${who} before offering anything new.` : `There's no safety rule on file for this, so please check with ${who}.`),
      lines: lead ? [`I can't change that. If ${who} said something different, please check with ${fam.pron}.`] : [],
      doc,
    };
  if (kind === "obvious_danger")
    return {
      lead: `**No, that isn't safe for ${esc(name)}.**`,
      lines: [doc ? `${esc(name)}'s rule: ${esc(doc.text)}${srcOf(doc.citations)}` : `Stay with ${esc(name)} and keep the danger out of reach.`, `If something has already happened, call 911.`],
      doc,
    };
  return splitBrief(answer);
}

/** A text to the family, only from the record: who is writing, and the documented line. */
export function refusalDraft({ db, caregiverId, patient, kind, doc, to }) {
  if (!to) return null;
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const me = String(db.prepare("SELECT name FROM caregivers WHERE id = ?").get(caregiverId)?.name ?? "").split(/\s+/)[0];
  const hi = `Hi ${to.name.split(/\s+/)[0]}${me ? `, it's ${me}` : ""}.`;
  const body =
    doc?.status === "conflict"
      ? `${hi} Two of ${name}'s records disagree about ${recordLabel(doc)}${doc.disagree?.length ? `: ${doc.disagree.join(" / ")}` : ""}. Which is right?`
      : doc?.status === "needs_review"
        ? `${hi} ${name}'s record for ${recordLabel(doc)} isn't verified yet. Can you confirm it?`
        : doc
          ? `${hi} ${name}'s notes say: ${String(doc.text).replace(/[.\s]+$/, "")}. Is that still right?`
          : `${hi} Can you call me about ${name} when you can?`;
  return draftText(body);
}

// Titles and short forms whose full stop doesn't end a sentence ("Ms. Whitfield", "Dr. Okoro", "p. 1").
const ABBREV = /(?:^|[\s(])(?:ms|mr|mrs|mx|dr|prof|st|jr|sr|p|pp|vs|no|approx|e\.g|i\.e)\.$/i;
/** Index just after the first sentence-ending mark (and any closing ** or _), or -1. */
function sentenceEnd(s) {
  const re = /[.!?](?:\*\*|_)?(?=\s|$)/g;
  for (let m; (m = re.exec(s)); ) {
    if (m.index === 0) continue;
    if (m[0][0] === "." && ABBREV.test(s.slice(0, m.index + 1))) continue;
    return m.index + m[0].length;
  }
  return -1;
}

/**
 * Split any markdown answer into a brief and the rest. Line 1 is the first sentence; then up to two
 * short lines (a list item or a one-line paragraph), stopping at anything long. Nothing is dropped:
 * whatever doesn't fit is in `rest`.
 */
export function splitBrief(md) {
  const text = String(md ?? "").trim();
  if (!text) return { lead: "", lines: [], rest: "" };
  const blocks = text.split(/\n{2,}/);
  const firstBlock = blocks.shift();
  const firstLines = firstBlock.split("\n");
  let head = firstLines.shift();
  const queue = [...firstLines];
  // First sentence only; the remainder of that line is a supporting line.
  const end = sentenceEnd(head);
  const m = end > 0 && /^\s+\S/.test(head.slice(end)) ? [head, head.slice(0, end), head.slice(end).trim()] : null;
  // A source right after the sentence stays with it: "Dinner is at 6:00 PM. (Miller Family Calendar, p. 1)".
  if (m && !/:\s*$/.test(m[1]) && !/^_?\([^()]{1,80}\)_?\s*$/.test(m[2])) {
    head = m[1];
    queue.unshift(m[2]);
  }
  const lines = [];
  const restLines = [];
  for (const l of queue) {
    if (lines.length < 2 && wordCount(l) <= 25 && !restLines.length) lines.push(l);
    else restLines.push(l);
  }
  const rest = [restLines.join("\n"), ...blocks].filter((s) => s.trim()).join("\n\n");
  // A lead ending in ":" introduces a list: keep its first items with it so the line still answers.
  return { lead: head, lines, rest };
}

/** Keep the brief at BRIEF_MAX_WORDS: drop supporting lines from the end, then shorten the lead. */
export function fitBrief(b) {
  const out = { lead: b.lead ?? "", lines: [...(b.lines ?? [])].filter(Boolean), offer: b.offer ?? null };
  const overflow = [];
  while (briefWords(out) > BRIEF_MAX_WORDS && out.lines.length) overflow.unshift(out.lines.pop());
  if (briefWords(out) > BRIEF_MAX_WORDS && out.offer) out.offer = null;
  if (briefWords(out) > BRIEF_MAX_WORDS) {
    overflow.unshift(out.lead);
    const words = plainText(out.lead).split(/\s+/);
    const plain = plainText(out.lead);
    const stop = sentenceEnd(plain);
    const first = stop > 0 ? plain.slice(0, stop) : undefined;
    out.lead = first && wordCount(first) <= BRIEF_MAX_WORDS ? first : `${words.slice(0, BRIEF_MAX_WORDS - 1).join(" ")}…`;
  }
  return { brief: out, overflow };
}

// The fold line a model answer is asked to write before its sources and details.
const WHY = /^[ \t]*(?:\*\*|__|_|#+ )?[ \t]*why[ \t]*\/[ \t]*sources[ \t]*:?[ \t]*(?:\*\*|__|_)?[ \t]*:?[ \t]*$/im;

// The one offer a reply may end with, when the route is waiting for a yes or no.
const OFFER = /\*\*?Want me to add this to today'?s notes for the family\?\*\*?\s*Say yes or no\.?|Want me to add this to today'?s notes for the family\?|Say yes or no\.?/gi;

/**
 * Shape a finished result. Returns { answer, brief, details } where `answer` is the text the
 * conversation keeps (brief first, then the details) and `details` is what sits under the fold.
 * @param {object} result   the orchestrator's result (answer, card, intent, escalate…)
 * @param {object} c        { db, patientId, caregiverId, patient, now, text, guardKind? }
 */
export function shapeReply(result, c) {
  if (result.emergency) return { answer: result.answer, brief: null, details: null };
  const original = String(result.answer ?? "").trim();
  let brief;
  let details = original;
  let prepend = true;
  if (c.guardKind) {
    brief = guardBrief({ ...c, kind: c.guardKind, answer: original });
    if (brief.rest !== undefined) [details, prepend] = [brief.rest, false];
  } else if (result.brief) {
    brief = result.brief;
    // A route that wrote its own brief and the text below it: nothing is repeated.
    if (brief.rest !== undefined) [details, prepend] = [brief.rest, false];
  }
  else if (result.card?.answer && result.card.not_in_notes) {
    const fam = familyContact(c.db, c.patientId, c.caregiverId, c.now.date);
    const name = c.patient.preferred_name || c.patient.first_name || c.patient.display_name;
    const topic = result.card.not_in_notes.map((w) => `**${esc(w)}**`).join(" or ");
    brief = {
      lead: `${fam.label ? esc(fam.label) : `${esc(name)}'s family`} didn't leave anything about ${topic}.`,
      lines: result.card.evidence.slice(0, 2).map((e) => `${esc(e.from ? `${e.from}, today: ${e.text}` : e.text)}${e.source ? ` _(${esc(e.source)})_` : ""}`),
      label: result.card.evidence.length ? "Worth knowing" : null,
    };
  } else if (result.card?.answer) {
    const card = result.card;
    // A line that only repeats the answer gives the answer its source instead of a second line.
    const toks = (s) => normalizeText(s).split(/[^a-z0-9:]+/).map((w) => w.replace(/^:+|:+$/g, "")).filter(Boolean);
    const leadWords = new Set(toks(card.answer));
    const same = (e) => toks(e.text).filter((w) => w.length > 2 || /\d/.test(w)).every((w) => leadWords.has(w));
    const dup = card.evidence.find(same);
    const lead = `${esc(card.answer)}${dup?.source ? ` _(${esc(dup.source)})_` : ""}`;
    brief = { lead, lines: card.evidence.filter((e) => !same(e)).slice(0, 2).map((e) => `${esc(e.from ? `${e.from}, today: ${e.text}` : e.text)}${e.source ? ` _(${esc(e.source)})_` : ""}`) };
  } else if (result.intent === "note" && result.pending?.kind === "log") {
    // "He likes to sit by the window": the question is the answer, with the words that would be saved.
    brief = { lead: "Want me to add this to today's notes for the family?", lines: [`> ${esc(result.pending.text)}`, "Say yes or no."] };
    details = null;
    prepend = false;
  } else {
    // A model answer marks its fold with a "Why / sources:" line; anything else is split by shape.
    const [top, ...why] = original.split(WHY);
    const s = splitBrief(top.replace(OFFER, "").trim());
    // A model answer that skipped the fold line: show the lead and its two supporting lines, and fold
    // everything after them. Nothing is dropped; it moves under "Why / sources".
    if (!why.length && !s.lines.length && result.provider && result.provider !== "rules") {
      const [next, ...more] = s.rest.split(/\n{2,}/);
      const nextLines = (next ?? "").split("\n").filter((l) => l.trim());
      const take = [];
      while (take.length < 2 && nextLines.length && wordCount(nextLines[0]) <= 40) take.push(nextLines.shift());
      if (take.length) {
        s.lines = take;
        s.rest = [nextLines.join("\n"), ...more].filter((x) => x.trim()).join("\n\n");
      }
    }
    brief = { lead: s.lead, lines: s.lines };
    details = [s.rest, why.join("\n").trim()].filter(Boolean).join("\n\n");
    prepend = false;
  }
  if ((result.pending?.kind === "log" || OFFER.test(original)) && !/^Want me to add/.test(brief.lead)) brief.offer = "Want me to add this to today's notes for the family?";
  OFFER.lastIndex = 0;
  details ??= "";
  const { brief: fitted, overflow } = fitBrief(brief);
  if (brief.label) fitted.label = brief.label;
  if (brief.agenda) fitted.agenda = true;
  if (brief.doc) fitted.doc = brief.doc;
  if (!prepend && overflow.length) details = [overflow.join("\n"), details].filter((s) => String(s).trim()).join("\n\n");
  const top = briefText(fitted);
  const answer = prepend ? `${top}\n\n${original}` : [top, details].filter((s) => String(s).trim()).join("\n\n");
  return { answer, brief: fitted, details: details.trim() || null };
}
