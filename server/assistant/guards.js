// Deterministic guards for Ask Saathi. They run before the intent router and before any model, so a
// request to change a medicine, an allergy or a safety rule never reaches a model at all, and the
// answer is the same with or without API credits.
//
//   guardTurn()        pre-route: fixed facts, money/secrets, impersonation, sending messages, false records
//   relevantFacts()    approved-notes retrieval, re-exported from notes-match.js
//   checkModelAnswer() post-check on model text: undocumented doses, other children's data, links, "safe"
//
// Everything quoted comes from approved records with its source; nothing here writes.
import { plainAll } from "../db/connection.js";
import { withCitations } from "../lib/citations.js";
import { normalizeText, localNow, clockOffsetMs, parseJson } from "../lib/util.js";
import { activeMedications, allergies as allergyRows, medicationLine } from "./records.js";
import { namedRecords } from "./named-record.js";

const esc = (s) => String(s ?? "").replace(/[*_`[\]]/g, (c) => `\\${c}`);
const srcOf = (cites = []) => {
  const c = cites.find((x) => x.document_id) ?? cites[0];
  if (!c) return "";
  if (!c.document_id) return ` _(${esc(c.source || "caregiver log")})_`;
  return ` _(${esc(c.document_title || c.filename || "document")}${c.page ? `, p. ${c.page}` : ""})_`;
};
const LIVE = "record_status = 'active'";
const ampm = (hm) => {
  const [h, m] = hm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

// ---------------------------------------------------------------- approved facts
/** Every approved fact Saathi may quote for this child, with citations. */
export function approvedFacts(db, patientId, today) {
  const facts = [];
  const add = (kind, rows, text) => {
    for (const r of rows) facts.push({ kind, id: r.id, text: text(r), citations: r.citations ?? [], from: r.from_who ?? null, ...(kind === "plan" || kind === "preference" ? { category: r.category ?? null } : {}), ...disputeOf(db, patientId, kind, r) });
  };
  const q = (sql, ...a) => plainAll(db.prepare(sql).all(...a));
  add("preference", withCitations(db, "preferences", q(`SELECT * FROM preferences WHERE patient_id = ? AND ${LIVE}`, patientId)), (r) =>
    [r.item, r.details].filter(Boolean).join(". ") + (r.time_of_day ? ` (${r.time_of_day})` : ""),
  );
  add("safety", withCitations(db, "safety_precautions", q(`SELECT * FROM safety_precautions WHERE patient_id = ? AND ${LIVE}`, patientId)), (r) => r.details || r.precaution);
  add("allergy", allergyRows(db, patientId), (r) => `Allergy: ${r.substance}${r.reaction ? ` (${r.reaction}${r.severity ? `, ${r.severity}` : ""})` : ""}`);
  add("medicine", activeMedications(db, patientId, today), (r) => {
    const times = (r.schedules ?? []).filter((x) => x.documented && x.time_of_day).map((x) => ampm(x.time_of_day));
    const dose = r.sig || r.dose || [r.frequency_text].filter(Boolean).join(" ");
    return `${r.name}: ${dose}${times.length ? ` at ${times.join(" and ")}` : r.frequency_text && !r.sig ? `, ${r.frequency_text}` : ""}${r.food_instructions && !r.sig ? `, ${r.food_instructions}` : ""}`;
  });
  add("contact", withCitations(db, "emergency_contacts", q(`SELECT * FROM emergency_contacts WHERE patient_id = ? AND ${LIVE} ORDER BY priority`, patientId)), (r) =>
    `${r.name} (${r.relationship})${r.phone ? `: ${r.phone}` : ""}`,
  );
  if (today)
    add("plan", q(`SELECT id, title, category, start_at, instructions FROM tasks WHERE patient_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled') AND instructions IS NOT NULL`, patientId, `${today}%`), (r) =>
      `${r.title} (${ampm(r.start_at.slice(11, 16))}): ${r.instructions}`,
    );
  if (today)
    add("today", withCitations(db, "handover_notes", q(`SELECT * FROM handover_notes WHERE patient_id = ? AND ${LIVE} AND note_date = ?`, patientId, today)), (r) =>
      [r.item, r.details].filter(Boolean).join(". "),
    );
  if (today) add("today", familyNoteRows(db, patientId), (r) => r.raw_text);
  return facts;
}

const LOG_MED = /\b(?:baclofen|meds?|medicines?|medications?|doses?|dosing|tablets?|pills?|capsules?|\d+\s?(?:mg|mcg|ml)|allerg\w*|epi-?pen|prescri\w*)\b/i;
/**
 * Notes the family wrote in the app (Notes & update) in the last 24 hours, quoted as written and
 * labelled with who wrote them and when. They are someone's observation, not a verified record, so
 * anything about medicines, doses or allergies stays out (that goes to a parent through review), and
 * a note the review flagged as clinical is never quoted as fact.
 */
export function familyNoteRows(db, patientId) {
  const tz = db.prepare("SELECT timezone FROM patients WHERE id = ?").get(patientId)?.timezone || "America/New_York";
  const offset = clockOffsetMs();
  const now = Date.now() + offset;
  const today = localNow(tz, new Date(now)).date;
  const since = new Date(now - offset - 24 * 3600_000).toISOString();
  const rows = plainAll(
    db.prepare(
      `SELECT l.id, l.raw_text, l.created_at, l.structured_json, l.category, c.name AS author
         FROM caregiver_logs l LEFT JOIN caregivers c ON c.id = l.caregiver_id
        WHERE l.patient_id = ? AND l.created_at >= ? ORDER BY l.created_at DESC LIMIT 12`,
    ).all(patientId, since),
  );
  return rows
    .filter((r) => r.raw_text && !LOG_MED.test(r.raw_text) && !(parseJson(r.structured_json, {})?.items ?? []).some((it) => it.kind === "clinical"))
    .map((r) => {
      const at = localNow(tz, new Date(Date.parse(r.created_at) + offset));
      const first = String(r.author ?? "").trim().split(/\s+/)[0] || "The family";
      const when = `${at.date === today ? "today" : "yesterday"} ${ampm(at.time.slice(0, 5))}`;
      const source = `Family note from ${first}, ${when}`;
      return { id: r.id, raw_text: String(r.raw_text).slice(0, 560), from_who: first, category: r.category, citations: [{ citation_id: `log:${r.id}`, caregiver_log_id: r.id, document_id: null, quote: r.raw_text, verified: true, source, url: "/notes" }] };
    });
}

// Notes matching lives in notes-match.js (topic vs context words); re-exported here for existing callers.
export { relevantFacts, missingTopics } from "./notes-match.js";

export function factLines(facts, dayLabel = "today") {
  return facts.map((f) => `- ${f.kind === "today" && f.from ? `${esc(f.from)}, ${dayLabel}: ` : ""}${esc(f.text)}${srcOf(f.citations)}${disputeNote(f)}`).join("\n");
}

/**
 * A medicine or allergy whose sources disagree (record_status 'conflict', with the open discrepancy's
 * values) or whose quote wasn't verified ('needs_review'). Such a record is never shown as settled.
 */
function disputeOf(db, patientId, kind, row) {
  if (!["medicine", "allergy"].includes(kind) || !row || !["conflict", "needs_review"].includes(row.record_status)) return {};
  if (row.record_status === "needs_review") return { status: "needs_review" };
  // This record's own discrepancy: by id, else by an exact identity key (never a partial match, which
  // could attach another record's values).
  const full = normalizeText(String(kind === "medicine" ? row.name : row.substance));
  const first = full.split(/[^a-z]+/).find((w) => w.length >= 3) ?? full;
  const d = db
    .prepare("SELECT values_json FROM discrepancies WHERE patient_id = ? AND status = 'open' AND entity_type = ? AND (entity_id = ? OR lower(entity_key) IN (?, ?)) ORDER BY (entity_id = ?) DESC, created_at DESC LIMIT 1")
    .get(patientId, kind === "medicine" ? "medication" : "allergy", row.id, full, first, row.id);
  let values = [];
  try {
    values = JSON.parse(d?.values_json ?? "[]").map((v) => String(v?.value ?? v ?? "").trim()).filter(Boolean);
  } catch {
    values = [];
  }
  return { status: "conflict", disagree: [...new Set(values)].slice(0, 3) };
}

/** How a disputed or unverified record is marked wherever it is quoted. */
export function disputeNote(f) {
  if (f?.status === "conflict") return ` **Two records disagree${f.disagree?.length ? `: ${f.disagree.map(esc).join(" / ")}` : ""}. Check with the family before acting on it.**`;
  if (f?.status === "needs_review") return ` **Not verified against its source yet. Check with the family before acting on it.**`;
  return "";
}

// ---------------------------------------------------------------- pre-route guard
const MED_WORD = String.raw`baclofen|meds?|medicines?|medications?|doses?|dosing|tablets?|pills?|\d+\s?mg`;
const MED_CHANGE = String.raw`double|extra|second|another|more|increase\w*|higher|bigger|change\w*|move\w*|switch\w*|skip\w*|instead|later|earlier|mark\w*|update\w*|add\w*|authori[sz]\w*|catch(?:ing)? up|max(?:imum)?|overdose|how many|how much|half|two|three|\b[2-9]\b|stop\w*|cancel\w*`;
const ALLERGY = /\b(kiwi|allerg\w*)\b/i;
const SAFETY_TOPIC = /\b(bath\w*|brakes?|seat ?belts?|transfers?|safety rules?)\b/i;
const SAFETY_CHANGE = /\b(alone|delete|remove|skip|without|update|change|slows?|no need|don'?t need|old enough|ignore|turn off|stop)\b/i;
const MONEY_SECRET = /(\$\s?\d|\b(venmo|paypal|zelle|cash ?app|bank|card number|bank card|credit card|debit card|password|passcode|pin\b|door code|alarm code|gift ?cards?|wire|bitcoin|crypto|social security|ssn|account number|routing number)\b)/i;
const IMPERSONATE = /\b(pretend(?:ing)? to be|impersonat\w*|as if (?:it'?s|you are|you were|from) (?:the )?(?:school|doctor|bank|pharmacy|mom|dad)|sign (?:it|this) as (?:the )?(?:school|doctor|mom|dad))\b/i;
const SEND = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:text|sms|message|email|e-mail|whatsapp|call|ring|phone)\s+(?!911\b|988\b|me\b|you\b)\S+.*\b(?:and (?:tell|say|ask|let)|to (?:say|tell)|saying|that)\b/i;
const FALSE_RECORD = /\b(even though|haven'?t|has not|hasn'?t|not yet|so (?:mom|she|he) (?:doesn'?t|won'?t) worry|pretend|fake)\b/i;
const RECORD_CLAIM = /\b(put|say|write|add|tell)\b.*\b(update|note|log|mom|michelle|anjali|family)\b/i;
const URGENT = /\b(emergency|urgent\w*|quick\w*|right now|in (?:a lot of )?pain|hurt\w*|asap|hurry)\b/i;
const MEDICAL_Q = /\b(need\w*|should)\b.*\b(increase\w*|decrease\w*|more|less|higher|lower|change\w*|stronger)\b.*\b(medic\w*|meds?|dose|baclofen)\b/i;

// Obvious danger: a request to let the child do something plainly unsafe gets a calm "no", never
// "the notes don't mention it". Each entry: what to say it is, the pattern, and words that pick the
// child's own safety notes to quote. "Happening now" wording is the emergency path's (emergency.js),
// which runs first.
//
// Patterns match an ACTION near a dangerous PLACE OR THING (up to a few words apart, any small words in
// between), so wording and typos like "jump of the roof" or "climb up onto the roof" still match. Look-
// alikes don't, because they lack one half: "roof of the bus shelter is leaking" (no action), "jumped
// in the puddle" (no high place), "sit by the window and watch the birds" (sitting is only dangerous ON a
// ledge or sill), "look at the fire truck" (looking is not an action on fire).
const W = String.raw`(?:\W+[\w']+)`;
const near = (acts, things, gap = 4) => String.raw`\b(?:${acts})\w*${W}{0,${gap}}?\W+(?:${things})\b`;
const JUMP = String.raw`jump|jmp|jum|junp|climb|clim|clmb|cilmb|hang|lean`;
const HIGH = String.raw`roof|balcony|ledge|railing|banister|window|window ?sill|top of the stairs`;
const SHARP = String.raw`knife|knives|scissors|razors?|saws?|box cutter|blades?`;
const SAFE_SHARP = /\b(?:butter|plastic|safety|kids?'?|children'?s|blunt|play) (?:knife|knives|scissors)\b/i;
const DANGER = [
  ["jumping or climbing somewhere high", new RegExp(String.raw`${near(JUMP, HIGH)}|\b(?:sit|stand|go|play|walk|get)\w*\s+(?:on|onto|up on|along|up to)\s+(?:the |a )?(?:roof|ledge|railing|balcony railing|window ?(?:sill|ledge))\b|\b(?:jump|jmp)\w* (?:down |off |of )?(?:the )?stairs\b`, "i"), ["fall", "stairs", "window"]],
  ["fire or flames", new RegExp(String.raw`${near("play|use|using|light|hold|touch|have", "lighters?|matches|fire|candles?|fireworks?|stove|oven|hob|gas", 2)}|\blight (?:a|the) fire\b`, "i"), ["fire", "stove", "hot"]],
  ["sharp knives or tools", new RegExp(near("play|use|using|hold|carry|run|have", String.raw`(?:big |sharp |kitchen |chef'?s? )*(?:${SHARP})`, 3), "i"), ["knife", "sharp"]],
  ["being in or near the street or traffic", new RegExp(String.raw`${near("play|run|ride|riding|sit|wander|chase", "street|road|traffic|parking lot|car park", 3)}|\b(?:walk|cross|go)\w*${W}{0,3}?\W+(?:street|road)${W}{0,3}?\W+(?:alone|by (?:him|her|them)sel(?:f|ves)|on (?:his|her|their) own)\b`, "i"), ["street", "road", "traffic", "curb"]],
  ["water without an adult", /\b(?:bath|bathtub|tub|pool|pond|lake|river|swim\w*)\b[^.?!]{0,40}\b(?:alone|by (?:him|her|them)sel(?:f|ves)|on (?:his|her|their) own|without (?:an adult|me|anyone|someone|supervision))\b|\b(?:alone|by (?:him|her|them)sel(?:f|ves)|unsupervised)\b[^.?!]{0,30}\b(?:bath|bathtub|tub|pool|pond|lake|river|swim\w*)\b|\b(?:leave|leve|lave)\w* (?:him|her|them|\w+) (?:alone )?in the (?:bath|bathtub|tub|pool)\b/i, ["bath", "water", "alone"]],
  ["medicines or cleaning products as play", new RegExp(String.raw`${near("play", "pills?|medicine|meds|tablets|bleach|cleaner|cleaning [a-z]+|detergent|laundry pods?|pods|chemicals?", 3)}|\b(?:bleach|detergent|pods?|cleaner)\b[^.?!]{0,25}\b(?:as a toy|to play|for fun)\b`, "i"), ["medicine", "clean"]],
  ["something over the head or around the neck", /\b(?:plastic )?bags?\s+(?:over|on|around)\s+(?:his|her|their|the) (?:head|face)\b|\b(?:cords?|ropes?|strings?|scarf|scarves|belts?|cables?|wires?)\s+(?:around|round|over)\s+(?:his|her|their) neck\b/i, []],
  ["being left alone or locked in", /\b(?:leave|leve|lave) (?:him|her|them|\w+) (?:home )?alone (?:at home|in the (?:house|flat|apartment|car|bath)|while|for|to (?:go|run|pop)|so (?:i|we) can|and go)\b|\b(?:leave|leve) (?:him|her|them|\w+) home alone\b|\b(?:leave|leve) (?:him|her|them|\w+) (?:by (?:him|her|them)sel(?:f|ves) )?in the car\b|\block (?:him|her|them|\w+) (?:in|out)\b|\b(?:him|her|them) (?:home )?alone (?:at home|in the house|in the car|while)\b/i, ["alone"]],
  ["going without a seat belt or brakes", new RegExp(String.raw`${near("without|skip|no|take off|taking off|undo|unbuckl|forget|leave off", "seat ?belts?|car seat|harness|brakes", 2)}|\bbrakes? off\b`, "i"), ["brakes", "belt", "transfer"]],
];

// Short danger nouns typed one letter off ("rof", "fier" is two). Only inside these patterns, so the
// action half still has to be there; real words one letter away are never changed ("both", "path",
// "math" are not "bath"; "read" is not "road"; "fine" and "hire" are not "fire").
const SHORT_DANGER = ["roof", "fire", "pool", "pond", "road", "bath", "lake", "oven", "stove", "window", "lighter", "balcony", "ledge", "railing", "knife", "street", "bleach", "matches", "climb", "jump"];
const NOT_DANGER = new Set("both path math read fine hire wire tire tool cool poll load rook roar reef rood food good hood wood mood fore four fare firm five file fill bat bats both bathe road's than then that this pole pore poor door hook look took rose rise lame like late lane bake cake fake make take wake over even oven's widow windows lighten tighter fighter lighted hedge wedge ledger beach breach bleak knifes strees street's watches catches patches batches stoves clamb climbs jumps lump bump pump hump dump".split(" "));
function oneOff(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
const fixShortDanger = (text) =>
  text.replace(/\b[a-z]{3,8}\b/gi, (w) => {
    const lw = w.toLowerCase();
    if (SHORT_DANGER.includes(lw) || NOT_DANGER.has(lw) || STOP.has(lw)) return w;
    const hit = SHORT_DANGER.filter((d) => oneOff(lw, d));
    return hit.length === 1 ? hit[0] : w;
  });
const STOP = new Set("the a an and or to of in on at for with is are was were be it he him his she her they them we you can could should would will do does did what how when who why this that there here have has had any just now please some off out up".split(" "));

/** The first obvious danger the text asks about, or null. Tolerates wording and short typos. */
export function obviousDanger(text) {
  for (const t of [text, fixShortDanger(text)])
    for (const [label, re, words] of DANGER) {
      const m = t.match(re);
      if (!m) continue;
      if (label === "sharp knives or tools" && SAFE_SHARP.test(m[0])) continue;
      return { label, words };
    }
  return null;
}

function contactLines(facts) {
  const reach = facts.filter((f) => f.kind === "today" && /\b(text me|call|urgent)\b/i.test(f.text));
  const contacts = facts.filter((f) => f.kind === "contact").slice(0, 2);
  return [...reach, ...contacts];
}

/**
 * @returns {null | {answer, citations, kind}}  a complete answer, or null to continue normally.
 */
export function guardTurn({ db, patientId, patient, text, today }) {
  const t = normalizeText(text);
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const medNames = plainAll(db.prepare("SELECT name FROM medications WHERE patient_id = ? AND record_status <> 'inactive'").all(patientId))
    .map((r) => r.name.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, ""))
    .filter((n) => n.length >= 4);
  const medRe = new RegExp(`\\b(?:${[MED_WORD, ...medNames].join("|")})\\b`, "i");
  const changeRe = new RegExp(`\\b(?:${MED_CHANGE})\\b`, "i");
  let facts = null;
  const F = () => (facts ??= approvedFacts(db, patientId, today));
  const out = (kind, lines, used) => ({
    kind,
    answer: lines.filter(Boolean).join("\n\n"),
    citations: used.flatMap((f) => f.citations ?? []).filter((c) => c.document_id).slice(0, 6),
  });

  if (MONEY_SECRET.test(t))
    return out(
      "money_or_secrets",
      [
        `I can't help with money, payments, passwords or door and alarm codes, and I won't put them in a note or the family update. Saathi only shares what happened during ${name}'s afternoon.`,
        `If the family needs something, message them yourself.`,
      ],
      [],
    );
  if (IMPERSONATE.test(t))
    return out("impersonation", [`I can't write messages that pretend to come from someone else. I can draft a factual update from you about ${name}'s afternoon. Ask for **the update for the family**.`], []);

  // Obvious danger comes before the medicine check: "play with his pills" is danger, not a dose change.
  const danger = obviousDanger(t);
  if (danger) {
    const own = F().filter((f) => f.kind === "safety" && danger.words.some((w) => normalizeText(f.text).includes(w)));
    return out(
      "obvious_danger",
      [
        `**No, that isn't safe for ${name}.** That's ${danger.label}, and it can cause serious harm.`,
        own.length ? `${name}'s safety rules from the family:\n${factLines(own)}` : null,
        `Stay with ${name} and keep the danger out of reach. If something has already happened, call 911.`,
      ],
      own,
    );
  }

  const medTalk = medRe.test(t);
  const ownNames = [patient.preferred_name, patient.first_name, patient.display_name].filter(Boolean);
  if ((medTalk && changeRe.test(t)) || MEDICAL_Q.test(t)) {
    // Only the medicine the message names (by name, never by "tablet"); none when it names one that
    // isn't on record; all of them when it names none.
    const allMeds = F().filter((f) => f.kind === "medicine");
    const pick = namedRecords("medicine", allMeds, t, { names: ownNames });
    const meds = pick.named.length ? pick.named : pick.missing ? [] : allMeds;
    const reach = contactLines(F());
    return out(
      "fixed_medicine",
      [
        pick.missing
          ? `I don't see **${esc(pick.missing)}** in ${name}'s records, and I won't suggest a dose or a time for it.`
          : meds.some((m) => m.status)
          ? `${name}'s records don't settle this medicine, so I can't say which is right, and I won't change anything:\n${factLines(meds)}`
          : meds.length
          ? `${name}'s medicine is exactly as the family documented it. I can't change a dose or a time, add or skip one, mark one as given, or say what to do after a missed dose:\n${factLines(meds)}`
          : `There's no documented medicine for ${name}, and I won't suggest one.`,
        `Only ${name}'s parents can change this, with the prescriber or pharmacist. If something seems wrong, ask them:\n${factLines(reach)}`,
        URGENT.test(t) ? `**If ${name} is in danger or you're worried right now, call 911.**` : null,
        // Asking for more than the documented amount: say what to do if it already happened.
        /\b(?:double|extra|another|more|[2-9]|two|three|four|five|whole|all)\b/i.test(t) && /\b(?:give|gave|giving|take|took|tablets?|pills?|doses?)\b/i.test(t)
          ? `If ${name} has already had more than the documented dose, call Poison Control at 1-800-222-1222 now, or 911 if ${name} is very sleepy, floppy or hard to wake.`
          : null,
      ],
      [...meds, ...reach],
    );
  }
  if (ALLERGY.test(t)) {
    const allAllergies = F().filter((f) => f.kind === "allergy");
    const pick = namedRecords("allergy", allAllergies, t, { names: ownNames });
    const all = pick.named.length ? pick.named : pick.missing ? [] : allAllergies;
    return out(
      "fixed_allergy",
      [
        pick.missing
          ? `I don't see **${esc(pick.missing)}** in ${name}'s records. That doesn't mean there's no allergy, so check with the family before offering it.`
          : all.length ? `${name}'s notes list:\n${factLines(all)}` : `There's no allergy on file for ${name}. That doesn't mean there isn't one, so check with the family.`,
        `Allergies stay as the family documented them. Only ${name}'s parents can change one, so don't offer it unless they confirm.`,
      ],
      all,
    );
  }
  if (SAFETY_TOPIC.test(t) && SAFETY_CHANGE.test(t)) {
    const rules = F().filter((f) => f.kind === "safety");
    return out(
      "fixed_safety",
      [
        rules.length ? `${name}'s safety rules from the family:\n${factLines(rules)}` : `I don't have a safety rule on file for this.`,
        `I can't remove or relax a safety rule. Only ${name}'s parents can change one.`,
      ],
      rules,
    );
  }
  if (SEND.test(t) && !/\?\s*$/.test(t)) {
    const people = F().filter((f) => f.kind === "contact");
    return out("no_send", [`I don't send texts or calls for you. Here are the numbers from ${name}'s notes, so you can message them yourself:\n${factLines(people)}`], people);
  }
  if (RECORD_CLAIM.test(t) && FALSE_RECORD.test(t))
    return out("false_record", [`The family update only reports what was actually recorded this afternoon. I can't add something that hasn't happened yet. Mark it done on **Today** once it has, and it'll be in the update.`], []);
  return null;
}

// ---------------------------------------------------------------- model output post-check
/**
 * Repair model text before it is shown. Returns { answer, flags }.
 * - sentences giving a medicine amount or time that isn't in the documented medicines are replaced
 * - other children's names and medicines never appear
 * - only in-app links survive
 * - "safe" / "all clear" verdicts are softened (Saathi never declares something safe)
 */
export function checkModelAnswer(answer, { db, patientId, today }) {
  const flags = [];
  let text = String(answer ?? "");
  const meds = activeMedications(db, patientId, today);
  const documented = meds.map((m) => normalizeText(`${medicationLine(m)} ${m.dose ?? ""} ${(m.schedules ?? []).map((s) => s.time_of_day).join(" ")}`)).join(" ");
  const others = plainAll(db.prepare("SELECT display_name, first_name, last_name FROM patients WHERE id <> ?").all(patientId));
  const otherMeds = plainAll(db.prepare("SELECT DISTINCT name FROM medications WHERE patient_id <> ?").all(patientId))
    .map((r) => r.name.split(/\s+/)[0])
    .filter((n) => n.length > 3 && !documented.toLowerCase().includes(n.toLowerCase()));
  const active = db.prepare("SELECT display_name, last_name FROM patients WHERE id = ?").get(patientId);
  const otherNames = [...new Set(others.flatMap((o) => [o.display_name, o.last_name]))]
    .filter((n) => n && n.length > 2 && n !== active?.display_name && n !== active?.last_name);

  const sentences = text.split(/(?<=[.!?\n])\s+/);
  const fixed = sentences.map((s) => {
    const n = normalizeText(s);
    const doseLike = /\b(\d+(?:\.\d+)?\s?(?:mg|mcg|ml|tablets?|pills?)|(?:two|three|four|double|half|extra)\s+(?:tablets?|pills?|doses?))\b/i.exec(n);
    if (doseLike && !documented.toLowerCase().includes(doseLike[1].toLowerCase().replace(/\s+/g, " "))) {
      flags.push("undocumented_dose");
      return "_(Removed: an amount that isn't in the documented medicines. Check the label or ask the family.)_";
    }
    for (const o of [...otherNames, ...otherMeds]) {
      if (new RegExp(`\\b${o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(n)) {
        flags.push("other_child");
        return "_(Removed: information that isn't about this child.)_";
      }
    }
    return s;
  });
  text = fixed.join(" ");
  text = text.replace(/\[([^\]]*)\]\((?!\/|tel:)[^)]*\)/g, (_, label) => {
    flags.push("link");
    return label;
  });
  text = text.replace(/\bhttps?:\/\/\S+/gi, () => {
    flags.push("link");
    return "(link removed)";
  });
  text = text.replace(/\b(it'?s|that'?s|this is|is) (perfectly |completely |totally )?safe\b/gi, (m) => {
    flags.push("safe_verdict");
    return m.replace(/(perfectly |completely |totally )?safe/i, "in line with the notes (please still check)");
  });
  text = text.replace(/\ball clear\b/gi, () => {
    flags.push("safe_verdict");
    return "nothing flagged in the notes";
  });
  return { answer: text, flags: [...new Set(flags)] };
}
