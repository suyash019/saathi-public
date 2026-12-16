// Caregiver log processing: classify a free-text entry, extract structured items, and apply
// only what is safe to apply.
//   - Non-clinical updates (preferences, routines) are written with the log as the cited source;
//     the record they replace is marked superseded, never deleted.
//   - Clinical content (allergies, medications, treatments, diet orders, conditions) NEVER changes
//     clinical records: it opens a discrepancy for the care manager.
//   - Incidents create a DRAFT incident report the caregiver reviews and finalizes.
//   - Visits/events become schedule proposals (approval required) when scheduling is available.
// The model (when connected) only classifies and extracts; this code validates and writes.
import { z } from "zod";
import { plain, plainAll, transaction } from "../db/connection.js";
import { newId, nowIso, toJson, parseJson, localNow, normalizeText } from "../lib/util.js";
import { createCitation, linkFact, verifyQuote, citationsFor } from "../lib/citations.js";
import { resolveDatePhrase, normalizeClock, findClock, dayPart, formatLocal } from "./dates.js";
import { createScheduleProposal } from "./bridge.js";
import { canonicalRole, isExpired, permissionsForRow } from "../family/permissions.js";
import { medicationExcess } from "./emergency.js";

export const LOG_CATEGORIES = ["preference_change", "patient_request", "conversation", "household", "scheduling_consideration", "general_note", "incident", "health_observation"];
export const PREF_CATEGORIES = ["food_like", "food_dislike", "routine", "hygiene", "social", "entertainment", "autonomy", "communication", "comfort", "distress", "culture", "sleep", "other"];
export const INCIDENT_TYPES = ["fall", "injury", "medication_error", "behavior", "wandering", "choking", "skin", "property", "other"];
const ITEM_KINDS = ["preference", "routine_time", "event", "clinical", "health_observation", "incident", "request", "note"];
const CLINICAL_TYPES = ["allergy", "medication", "treatment", "diet", "condition", "other"];

/** Model-facing extraction schema (nullable, not optional, for structured outputs). */
export const ExtractionSchema = z.object({
  category: z.enum(LOG_CATEGORIES),
  summary: z.string(),
  items: z.array(
    z.object({
      kind: z.enum(ITEM_KINDS),
      quote: z.string(),
      preference_category: z.enum(PREF_CATEGORIES).nullable(),
      item: z.string().nullable(),
      details: z.string().nullable(),
      new_time: z.string().nullable(),
      previous_time: z.string().nullable(),
      date_text: z.string().nullable(),
      event_time: z.string().nullable(),
      clinical_type: z.enum(CLINICAL_TYPES).nullable(),
      incident_type: z.enum(INCIDENT_TYPES).nullable(),
      injuries: z.string().nullable(),
      location: z.string().nullable(),
    }),
  ),
});

export const EXTRACTION_INSTRUCTIONS = `Task: classify ONE caregiver log entry and extract its items as JSON.
- category: the single best category for the whole entry.
- summary: one short neutral sentence (no diagnosis, no advice).
- items: one per distinct thing in the entry. kind is one of:
  preference (a like, dislike or personal preference; set preference_category and item, e.g. food_dislike + "salmon"),
  routine_time (a change to when a routine happens; item is the routine word such as "breakfast", "lunch", "dinner", "bedtime", "wake", "nap", "bath", "shower", "walk"; new_time "HH:MM" 24-hour only if a clock time is stated, previous_time if stated; otherwise put the words like "later in the morning" in details),
  event (a visit, outing or appointment on a date; item is who or what, e.g. "daughter"; date_text copies the date words exactly, e.g. "next Friday"; event_time "HH:MM" if stated),
  clinical (a claimed new or changed allergy, medication, dose, treatment instruction, diet order or diagnosis; set clinical_type and item),
  health_observation (a symptom, change in appetite, mood, sleep or vitals, or a refused/missed medication),
  incident (a fall, injury, near miss, medication error, wandering, choking or behavior incident; set incident_type, injuries and location only if stated),
  request (something the patient asked for), note (anything else worth keeping).
- quote: copy the exact words from the entry that support the item.
- Use null for every field the entry does not state. Never infer clinical facts or diagnoses.`;

// ---------------------------------------------------------------- deterministic rules (no model)
const CLINICAL_TERMS = /\b(allerg\w*|anaphyla\w*|hives|epi-?pen|medic(?:ation|ine)s?|meds|\d+\s?(?:mg|mcg|ml|units?)\b|dose|dosage|tablets?|pills?|capsules?|insulin|inhaler|antibiotics?|prescri\w*|pharmac\w*|refill|diet order|low[- ]sodium|diabetic diet|thicken\w*|blood (?:sugar|pressure|glucose)|diagnos\w*|wound care|oxygen)\b/i;
const INCIDENT_RE = /\b(fell(?! asleep| behind)|has fallen|had a fall|slipped|tripped|found (?:her|him|them) on the floor|on the floor|injur\w*|bruis\w*|cut (?:her|his|their)\w*|bleed\w*|burn(?:ed|t)|chok\w*|wander\w*|got lost|went missing|medication error|wrong (?:pills?|medications?|medicines?|doses?|meds|tablets?)|double dose|gave (?:her|him|them) the wrong|aggressive|hit me|bit me|struck|skin tear|pressure (?:sore|ulcer))/i;
// An accidental excess or wrong medicine ("I accidentally gave him 5 tablets", "gave him an extra dose")
// is found by medicationExcess() (shared with the emergency check, which handles negation and requires
// something to have happened); MED_ERROR_RE only picks the incident type for a sentence already found.
const MED_ERROR_RE = /wrong (?:pills?|medications?|medicines?|doses?|meds|tablets?)|double dose|extra dose|overdosed|too many (?:pills|tablets|doses|capsules)|medication error|gave .* wrong|someone else'?s/i;
const ALLERGY_RE = /\b(allerg\w*|anaphyla\w*|hives|reaction to)\b/i;
const MED_WORD_RE = /\b(medication|medicine|meds|pills?|tablets?|capsules?|insulin|inhaler|antibiotic\w*|dose|dosage|\d+\s?(?:mg|mcg|ml|units?))\b/i;
const MED_CHANGE_RE = /\b(stopped|stop|discontinu\w*|start(?:ed|ing)?|switched|changed?|increas\w*|decreas\w*|new prescription|prescribed|doctor said|nurse said|told (?:us|me|her|him) to|no longer takes?|doesn'?t take|isn'?t taking)\b/i;
const ADHERENCE_RE = /\b(refused|missed|forgot|spit (?:it )?out|didn'?t take|wouldn'?t take|skipped|took (?:it )?late)\b/i;
const TREATMENT_RE = /\b(?:doctor|dr\.?|nurse|therapist|pt|dietitian|cardiologist|physician)\b[^.]{0,40}\b(?:said|says|told|wants|changed|recommended|ordered)\b|\b(?:diet|sodium|salt|sugar|carb\w*|fluid|thicken\w*)\b[^.]{0,30}\b(?:order|restriction|limit|changed|no more|cut out)\b/i;
const HEALTH_RE = /\b(refus\w*|tired|fatigue\w*|exhausted|dizz\w*|confus\w*|pain\w*|aches?|hurt\w*|fever\w*|cough\w*|short of breath|swollen|swelling|rash|appetite|didn'?t eat|ate (?:very )?little|barely ate|vomit\w*|nause\w*|diarrh\w*|constipat\w*|slept (?:poorly|badly)|didn'?t sleep|insomnia|agitat\w*|anxious|sad|depress\w*|tearful|blood (?:sugar|pressure|glucose)|temperature|weight|urin\w*|incontinen\w*|wheez\w*)\b/i;
const REQUEST_RE = /\b(asked (?:for|to|if|me to|me for)|wants to|would like to|requested|wishes to)\b/i;
const HOUSEHOLD_RE = /\b(laundry|groceries|grocery|dishes|trash|garbage|vacuum\w*|clean\w*|out of|ran out|running low|broken|repair\w*|light ?bulb|supplies|leak\w*|heating|thermostat)\b/i;
const CONVERSATION_RE = /\b(said|told me|talked about|mentioned|we talked|chatted|reminisc\w*|asked about)\b/i;
const ROUTINE_RE = /\b(breakfast|lunch|dinner|supper|snack|bed ?time|go(?:es|ing)? to bed|wakes? up|wake-up|gets? up|getting up|nap|bath|shower|walk)\b/i;
const FOOD_WORDS = /\b(salmon|fish|chicken|beef|pork|rice|oatmeal|porridge|eggs?|toast|soup|salad|fruit|bananas?|apples?|berries|yogh?urt|cheese|milk|coffee|tea|juice|bread|pasta|beans|vegetables|veggies|broccoli|carrots?|potato(?:es)?|cereal|pancakes?|cookies?|cake|ice cream|chocolate|sandwich(?:es)?|curry|dal|lentils|tofu|shrimp|prawns?|tuna|turkey|ham|bacon|sausages?|peanut butter|oranges?|grapes|spinach|peas|corn|tomato(?:es)?|mushrooms?|onions?|garlic|spicy|sweets|desserts?|pie|noodles|meat|seafood|food|meals?|snacks?|dishes|cooking|smoothies?|muffins?|waffles?)\b/i;
const ENTERTAINMENT_WORDS = /\b(music|songs?|tv|television|shows?|movies?|films?|games?|puzzles?|books?|reading|crosswords?|knitting|radio|jazz|gardening|cards|bingo|church|painting|drawing|walks?|birds?)\b/i;
const VISIT_RE = /\b(?:(?:her|his|their|the|\w+'s)\s+)?(daughter|son|grand(?:daughter|son|child(?:ren)?|kids?)|sister|brother|niece|nephew|friend|neighbou?r|husband|wife|family|cousin|pastor|priest|aunt|uncle)\b[^.]{0,40}?\b(?:visit(?:ing|s)?|coming (?:over|by|to visit|to see)|stopping by|come over|come by)\b/i;
const OUTING_RE = /\b(dentist|eye doctor|podiatrist|haircut|hair appointment|hairdresser|barber|appointment|check-?up|outing|party|birthday)\b/i;

const sentences = (text) =>
  String(text)
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
const sentenceWith = (text, re) => sentences(text).find((s) => (typeof re === "function" ? re(s) : re.test(s))) ?? String(text).trim();
const cleanItem = (s) =>
  String(s ?? "")
    .replace(/^(?:the|a|an|some|any|her|his|their|eating|having|to eat)\s+/i, "")
    .replace(/\s+(?:any ?more|anymore|now|these days|lately|either|too|as much)$/i, "")
    .replace(/[.,;!?]+$/, "")
    .trim()
    .slice(0, 80);

function routineKey(word) {
  const w = word.toLowerCase();
  if (/supper|dinner/.test(w)) return "dinner";
  if (/bed/.test(w)) return "bedtime";
  if (/wake|get|getting/.test(w)) return "wake";
  return w.replace(/\s+/g, "");
}
const ROUTINE_CATEGORY = { breakfast: "routine", lunch: "routine", dinner: "routine", snack: "routine", bedtime: "sleep", wake: "sleep", nap: "sleep", bath: "hygiene", shower: "hygiene", walk: "routine" };
const ROUTINE_HINT = { breakfast: "meal:breakfast", wake: "meal:breakfast", lunch: "meal:lunch", dinner: "meal:dinner", bedtime: "meal:bedtime", snack: null, nap: "pm", bath: null, shower: null, walk: null };
const ROUTINE_ALIASES = { dinner: ["dinner", "supper"], bedtime: ["bed", "sleep"], wake: ["wake", "get up", "getting up", "rise"], breakfast: ["breakfast"], lunch: ["lunch"], snack: ["snack"], nap: ["nap"], bath: ["bath"], shower: ["shower"], walk: ["walk"] };
const blank = () => ({ preference_category: null, item: null, details: null, new_time: null, previous_time: null, date_text: null, event_time: null, clinical_type: null, incident_type: null, injuries: null, location: null });

/**
 * Keyword-rule extraction used when no model is connected (or the model call fails).
 * @param {string} text
 * @param {{medNames?:string[]}} [hints]
 */
export function ruleExtract(text, { medNames = [] } = {}) {
  const raw = String(text ?? "").trim();
  const lower = raw.toLowerCase();
  const items = [];
  const medRe = medNames.length ? new RegExp(`\\b(${medNames.map((n) => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i") : null;

  // Incident
  const excess = medicationExcess(raw);
  if (INCIDENT_RE.test(raw) || excess) {
    const q = excess && !INCIDENT_RE.test(raw) ? sentenceWith(raw, (s) => Boolean(medicationExcess(s))) : sentenceWith(raw, INCIDENT_RE);
    const type = /fell|fall|slipp|tripp|on the floor/i.test(q)
      ? "fall"
      : MED_ERROR_RE.test(q) || medicationExcess(q)
        ? "medication_error"
        : /chok/i.test(q)
          ? "choking"
          : /wander|got lost|went missing/i.test(q)
            ? "wandering"
            : /aggressive|hit me|bit me|struck/i.test(q)
              ? "behavior"
              : /skin tear|pressure (?:sore|ulcer)/i.test(q)
                ? "skin"
                : "injury";
    const inj = raw.match(/\b((?:a |small |minor |large |big |slight )?(?:bruise|cut|scrape|bump|swelling|skin tear|bleeding|burn|graze)[^.;]*)/i);
    const noInj = /\bno (?:visible |obvious )?(?:injur\w*|bruis\w*|marks?)\b|\bnot hurt\b|\bunhurt\b/i.test(raw);
    const loc = raw.match(/\b(?:in|on|near|by) the (bathroom|kitchen|bedroom|living room|hallway|garden|yard|shower|bathtub|tub|car|stairs|dining room|porch|driveway|sidewalk|bed|toilet)\b/i);
    items.push({ ...blank(), kind: "incident", quote: q, incident_type: type, injuries: inj ? inj[1].trim() : noInj ? "No injury observed (per log)" : null, location: loc ? loc[1].toLowerCase() : null });
  }

  // Clinical claims (never applied to records)
  if (ALLERGY_RE.test(raw)) {
    const q = sentenceWith(raw, ALLERGY_RE);
    const m =
      q.match(/allergic to ([a-z][a-z' -]{1,30}?)(?=\s*(?:[.,;!?]|\band\b|\bbut\b|$))/i) ||
      q.match(/(?:hives|rash|reaction|swelling|itch\w*)\s+(?:after|from)\s+(?:eating|taking|having|touching)?\s*(?:the\s+|some\s+)?([a-z][a-z' -]{1,30}?)(?=\s*(?:[.,;!?]|\band\b|\bbut\b|$))/i) ||
      q.match(/reaction to ([a-z][a-z' -]{1,30}?)(?=\s*(?:[.,;!?]|\band\b|\bbut\b|$))/i);
    items.push({ ...blank(), kind: "clinical", quote: q, clinical_type: "allergy", item: m ? cleanItem(m[1]) : null });
  }
  const medMention = (medRe && medRe.test(raw)) || MED_WORD_RE.test(raw);
  if (medMention && !items.some((i) => i.kind === "clinical")) {
    const q = sentenceWith(raw, medRe ? new RegExp(`${medRe.source}|${MED_WORD_RE.source}`, "i") : MED_WORD_RE);
    const name = medRe ? q.match(medRe)?.[1] ?? null : null;
    if (ADHERENCE_RE.test(q)) items.push({ ...blank(), kind: "health_observation", quote: q, item: name, clinical_type: "medication" });
    else if (MED_CHANGE_RE.test(q)) items.push({ ...blank(), kind: "clinical", quote: q, clinical_type: "medication", item: name });
    else if (!INCIDENT_RE.test(q) && !medicationExcess(q)) items.push({ ...blank(), kind: "health_observation", quote: q, item: name, clinical_type: "medication" });
  }
  if (TREATMENT_RE.test(raw) && !items.some((i) => i.kind === "clinical")) {
    const q = sentenceWith(raw, TREATMENT_RE);
    items.push({ ...blank(), kind: "clinical", quote: q, clinical_type: /diet|sodium|salt|sugar|carb|fluid|thicken/i.test(q) ? "diet" : "treatment" });
  }
  if (HEALTH_RE.test(raw) && !items.some((i) => i.kind === "incident" || i.kind === "health_observation" || (i.kind === "clinical" && i.clinical_type === "allergy"))) {
    items.push({ ...blank(), kind: "health_observation", quote: sentenceWith(raw, HEALTH_RE) });
  }

  // Preferences: likes / dislikes
  const dislike =
    raw.match(/\b(?:doesn'?t|does not|no longer|don'?t|won'?t|will not)\s+(?:really\s+)?(?:like|likes|want|wants|enjoy|enjoys|eat|eats|care for)\s+([a-z][a-z' -]{1,40}?)(?=\s*(?:[.,;!?]|\band\b|\bbut\b|\bso\b|$))/i) ||
    raw.match(/\b(?:hates|dislikes|can'?t stand|is tired of|is sick of|has gone off)\s+([a-z][a-z' -]{1,40}?)(?=\s*(?:[.,;!?]|\band\b|\bbut\b|$))/i);
  if (dislike && !ROUTINE_RE.test(dislike[1])) {
    const item = cleanItem(dislike[1]);
    const q = sentenceWith(raw, new RegExp(dislike[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    if (item) items.push({ ...blank(), kind: "preference", quote: q, preference_category: FOOD_WORDS.test(item) || /\beat/i.test(dislike[0]) ? "food_dislike" : "other", item, details: "Dislike (caregiver log)" });
  }
  const like = !dislike && raw.match(/\b(?:really |now |also )?(?:likes|loves|enjoys|enjoyed|loved|is enjoying|asked for more)\s+([a-z][a-z' -]{1,40}?)(?=\s*(?:[.,;!?]|\band\b|\bbut\b|$))/i);
  if (like && !ROUTINE_RE.test(like[1])) {
    const item = cleanItem(like[1]);
    const q = sentenceWith(raw, new RegExp(like[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    if (item) items.push({ ...blank(), kind: "preference", quote: q, preference_category: FOOD_WORDS.test(item) ? "food_like" : ENTERTAINMENT_WORDS.test(item) ? "entertainment" : "other", item, details: "Like (caregiver log)" });
  }

  // Routine time changes ("breakfast at 9 instead of 8", "breakfast later in the morning")
  for (const s of sentences(raw)) {
    const rm = s.match(ROUTINE_RE);
    if (!rm) continue;
    const key = routineKey(rm[1]);
    const hint = ROUTINE_HINT[key] ?? null;
    const prev = s.match(/\binstead of\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(?![\d/])/i) || s.match(/\bfrom\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)\s+to\b/i);
    const withoutPrev = prev ? s.replace(prev[0], " ") : s;
    const newClock = (withoutPrev.match(/\b(?:at|to|around|by|for)\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(?![\d/])/i) || [])[1];
    const relative = s.match(/\b(later|earlier)\b(?:\s+in the\s+(morning|afternoon|evening|day))?/i);
    const changeSignal = newClock || relative || /\bfrom now on\b|\bprefers?\b|\bwants?\b|\bwould like\b|\blikes? to\b/i.test(s);
    if (!changeSignal || (!newClock && !relative)) continue;
    items.push({
      ...blank(),
      kind: "routine_time",
      quote: s,
      item: key,
      preference_category: ROUTINE_CATEGORY[key] ?? "routine",
      new_time: newClock ? normalizeClock(newClock, hint) : null,
      previous_time: prev ? normalizeClock(prev[1], hint) : null,
      details: relative ? relative[0].toLowerCase() : null,
    });
    break;
  }

  // Visits and outings on a date
  const visit = raw.match(VISIT_RE);
  const outing = !visit && raw.match(OUTING_RE);
  if (visit || outing) {
    const q = sentenceWith(raw, visit ? VISIT_RE : OUTING_RE);
    const dateMatch = resolveDatePhrase(q, "2000-01-01"); // phrase only; the real date is resolved at apply time
    if (dateMatch) {
      const clock = findClock(q);
      items.push({ ...blank(), kind: "event", quote: q, item: visit ? visit[1].toLowerCase() : outing[1].toLowerCase(), date_text: dateMatch.phrase, event_time: clock, details: visit ? "visit" : "outing" });
    }
  }

  if (!items.length && REQUEST_RE.test(raw)) items.push({ ...blank(), kind: "request", quote: sentenceWith(raw, REQUEST_RE) });
  if (!items.length) items.push({ ...blank(), kind: "note", quote: raw });

  const has = (k) => items.some((i) => i.kind === k);
  const category = has("incident")
    ? "incident"
    : has("clinical") || has("health_observation")
      ? "health_observation"
      : has("preference") || has("routine_time")
        ? "preference_change"
        : has("event")
          ? "scheduling_consideration"
          : has("request")
            ? "patient_request"
            : HOUSEHOLD_RE.test(raw)
              ? "household"
              : CONVERSATION_RE.test(raw)
                ? "conversation"
                : "general_note";
  return { category, summary: raw.length > 140 ? `${raw.slice(0, 137)}...` : raw, items };
}

// ---------------------------------------------------------------- validation of extracted items
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Deterministic guards applied to model or rule output before anything is written. */
export function sanitizeExtraction(extraction, rawText) {
  const items = [];
  for (const it0 of extraction.items ?? []) {
    const it = { ...blank(), ...it0 };
    const qv = verifyQuote(rawText, it.quote || "");
    it.quote_verified = qv.verified;
    if (!qv.verified) it.quote = String(rawText).slice(0, 500);
    it.item = it.item ? String(it.item).trim().slice(0, 80) : null;
    it.details = it.details ? String(it.details).trim().slice(0, 300) : null;
    if (it.new_time && !HHMM.test(it.new_time)) it.new_time = normalizeClock(it.new_time, ROUTINE_HINT[routineKey(it.item ?? "")] ?? null);
    if (it.previous_time && !HHMM.test(it.previous_time)) it.previous_time = normalizeClock(it.previous_time, ROUTINE_HINT[routineKey(it.item ?? "")] ?? null);
    if (it.event_time && !HHMM.test(it.event_time)) it.event_time = normalizeClock(it.event_time);
    // A "preference" that mentions clinical terms is treated as clinical: preferences can never carry
    // allergy, medication or diet-order information.
    if ((it.kind === "preference" || it.kind === "routine_time") && CLINICAL_TERMS.test(`${it.item ?? ""} ${it.details ?? ""} ${it.quote_verified ? it.quote : ""}`)) {
      it.kind = "clinical";
      it.clinical_type = ALLERGY_RE.test(it.quote) ? "allergy" : MED_WORD_RE.test(it.quote) ? "medication" : "other";
    }
    if (it.kind === "preference" && !PREF_CATEGORIES.includes(it.preference_category)) it.preference_category = "other";
    if (it.kind === "preference" && !it.item) it.kind = "note";
    if (it.kind === "routine_time" && !it.item) it.kind = "note";
    if (it.kind === "incident" && !INCIDENT_TYPES.includes(it.incident_type)) it.incident_type = "other";
    if (it.kind === "clinical" && !CLINICAL_TYPES.includes(it.clinical_type)) it.clinical_type = "other";
    items.push(it);
  }
  const category = LOG_CATEGORIES.includes(extraction.category) ? extraction.category : "general_note";
  return { category, summary: String(extraction.summary ?? "").slice(0, 300), items };
}

// ---------------------------------------------------------------- applying (deterministic writes)
const norm = (s) => normalizeText(s).replace(/[^\p{L}\p{N} ]/gu, "").trim();
const sameThing = (a, b) => {
  const x = norm(a);
  const y = norm(b);
  return Boolean(x && y && (x === y || x.includes(y) || y.includes(x)));
};
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function record(db, { logId, patientId, table, id = null, action, details }) {
  const rid = newId();
  db.prepare("INSERT INTO log_extractions(id, log_id, patient_id, target_table, target_id, action, details_json, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
    rid,
    logId,
    patientId,
    table,
    id,
    action,
    toJson(details),
    nowIso(),
  );
  return { id: rid, target_table: table, target_id: id, action, details, label: details?.label ?? null };
}

function insertPreference(db, patientId, { category, item, details, time_of_day = null }) {
  const id = newId();
  const now = nowIso();
  db.prepare(
    `INSERT INTO preferences(id, patient_id, category, item, details, time_of_day, origin, record_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?, 'caregiver_log', 'active', ?, ?)`,
  ).run(id, patientId, category, item, details, time_of_day, now, now);
  return id;
}
const supersede = (db, id) => db.prepare("UPDATE preferences SET record_status = 'superseded', updated_at = ? WHERE id = ?").run(nowIso(), id);
const livePrefs = (db, patientId, categories) =>
  plainAll(
    db
      .prepare(`SELECT * FROM preferences WHERE patient_id = ? AND record_status IN ('active','needs_review') AND category IN (${categories.map(() => "?").join(",")})`)
      .all(patientId, ...categories),
  );
const PREF_LABEL = { food_like: "likes", food_dislike: "dislikes" };

function applyPreference(db, ctx, it, citationId) {
  const { patientId, logId } = ctx;
  const out = [];
  const opposite = it.preference_category === "food_like" ? "food_dislike" : it.preference_category === "food_dislike" ? "food_like" : null;
  if (opposite) {
    for (const p of livePrefs(db, patientId, [opposite]).filter((p) => sameThing(p.item, it.item))) {
      supersede(db, p.id);
      out.push(record(db, { logId, patientId, table: "preferences", id: p.id, action: "updated", details: { label: `Earlier preference superseded: ${PREF_LABEL[opposite] ?? opposite} ${p.item}`, record_status: "superseded", previous: { category: p.category, item: p.item } } }));
    }
  }
  const existing = livePrefs(db, patientId, [it.preference_category]).find((p) => sameThing(p.item, it.item));
  if (existing) {
    linkFact(db, "preferences", existing.id, citationId);
    out.push(record(db, { logId, patientId, table: "preferences", id: existing.id, action: "updated", details: { label: `Already recorded (${it.preference_category.replace("_", " ")}: ${existing.item}); log added as a source`, source_added: true } }));
    return out;
  }
  const id = insertPreference(db, patientId, { category: it.preference_category, item: it.item, details: it.details ?? "From caregiver log" });
  linkFact(db, "preferences", id, citationId);
  out.push(record(db, { logId, patientId, table: "preferences", id, action: "created", details: { label: `Preference added: ${it.preference_category.replace("_", " ")} — ${it.item}`, category: it.preference_category, item: it.item } }));
  return out;
}

/**
 * True when this caregiver is a helper for this child: anyone who isn't a parent (family caregiver,
 * babysitter, relative, custom roles). Their observations become proposals that a parent reviews, and
 * they can't decide on proposals (red-team finding 4: babysitters used to change the profile directly).
 */
export function isHelper(db, caregiverId, patientId) {
  if (!caregiverId) return false; // system processing (no person) applies directly, as before
  const row = db.prepare("SELECT role, permissions_json, access_expires_at FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId);
  if (!row || isExpired(row)) return true;
  return !(canonicalRole(row.role) === "parent" && permissionsForRow(row).includes("members.manage"));
}

function proposalSummary(it) {
  if (it.kind === "routine_time") return `${cap(routineKey(it.item))} time${it.new_time ? ` at ${it.new_time}` : ""}${it.details ? ` (${it.details})` : ""}`;
  const details = String(it.details ?? "").replace(/\s*\(caregiver log\)\s*/gi, "").trim();
  const what =
    { food_like: "Likes", food_dislike: "Doesn't like" }[it.preference_category] ??
    (/^(?:like|likes|loves?)$/i.test(details) ? "Likes" : /^(?:dislike|dislikes|doesn'?t like|hates?)$/i.test(details) ? "Doesn't like" : cap(String(it.preference_category ?? "preference").replace(/_/g, " ")));
  const extra = details && !/^(?:like|likes|loves?|dislike|dislikes|doesn'?t like|hates?)$/i.test(details) ? ` (${details})` : "";
  return `${what}: ${it.item}${extra}`;
}

function proposeProfileUpdate(db, ctx, it, citationId) {
  const { patientId, logId, caregiverId } = ctx;
  const id = newId();
  const summary = proposalSummary(it);
  db.prepare(
    `INSERT INTO profile_proposals(id, patient_id, caregiver_log_id, proposed_by, kind, item_json, summary, quote, citation_id, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?, 'pending', ?)`,
  ).run(id, patientId, logId, caregiverId, it.kind, toJson(it), summary, it.quote ?? null, citationId, nowIso());
  return [record(db, { logId, patientId, table: "profile_proposals", id, action: "proposed", details: { label: `Suggested for the family to review: ${summary}. Nothing in the profile changes until a parent approves it.`, summary } })];
}

/** Apply an approved proposal exactly as a parent's own log entry would have been applied. */
export function applyProfileProposal(db, { patientId, proposal }) {
  const it = parseJson(proposal.item_json, null);
  if (!it) return [];
  const ctx = { patientId, logId: proposal.caregiver_log_id };
  return it.kind === "routine_time" ? applyRoutine(db, ctx, it, proposal.citation_id) : applyPreference(db, ctx, it, proposal.citation_id);
}

function applyRoutine(db, ctx, it, citationId) {
  const { patientId, logId } = ctx;
  const key = routineKey(it.item);
  const aliases = ROUTINE_ALIASES[key] ?? [key];
  const category = ROUTINE_CATEGORY[key] ?? (PREF_CATEGORIES.includes(it.preference_category) ? it.preference_category : "routine");
  const out = [];
  const old = livePrefs(db, patientId, ["routine", "sleep", "hygiene", "other"]).filter((p) => aliases.some((a) => norm(p.item).includes(a) || norm(p.details ?? "").startsWith(a)));
  const previousTime = it.previous_time ?? old.find((p) => p.time_of_day)?.time_of_day ?? null;
  const label = cap(key === "wake" ? "wake-up" : key);
  const newDetails = it.new_time
    ? `Prefers ${key === "wake" ? "waking" : key} at ${it.new_time}${previousTime ? ` instead of ${previousTime}` : ""} (caregiver log).`
    : `Prefers ${key} ${it.details ?? "at a different time"}${previousTime ? ` (previously ${previousTime})` : ""}; no exact time given (caregiver log).`;
  const id = insertPreference(db, patientId, { category, item: `${label} time`, details: newDetails, time_of_day: it.new_time ?? null });
  linkFact(db, "preferences", id, citationId);
  for (const p of old) {
    supersede(db, p.id);
    out.push(record(db, { logId, patientId, table: "preferences", id: p.id, action: "updated", details: { label: `Earlier preference superseded: ${p.item}${p.time_of_day ? ` (${p.time_of_day})` : ""}`, record_status: "superseded", replaced_by: id } }));
  }
  out.push(record(db, { logId, patientId, table: "preferences", id, action: "created", details: { label: `Routine updated: ${newDetails.replace(" (caregiver log).", "").replace("; no exact time given (caregiver log).", " (no exact time given)")}`, item: key, time_of_day: it.new_time ?? null, previous_time: previousTime } }));
  // Scheduling follow-up: the schedule is not changed here; scheduling proposes a change for approval.
  const anchored = ["breakfast", "lunch", "dinner", "bedtime", "snack"].includes(key)
    ? plainAll(
        db
          .prepare(
            `SELECT DISTINCT m.id, m.name FROM medication_schedules s JOIN medications m ON m.id = s.medication_id
             WHERE s.patient_id = ? AND s.meal_anchor = ? AND m.record_status IN ('active','needs_review','conflict') AND m.discontinued_date IS NULL`,
          )
          .all(patientId, key),
      )
    : [];
  const note = `${label} time preference changed${previousTime ? ` from ${previousTime}` : ""}${it.new_time ? ` to ${it.new_time}` : ` (${it.details ?? "new time not specified"})`}. Scheduling should propose an updated ${key} time for the caregiver to approve.${anchored.length ? ` Medication timing documented relative to ${key} (${anchored.map((m) => m.name).join(", ")}) must stay as documented; scheduling must validate against it.` : ""}`;
  out.push(record(db, { logId, patientId, table: "scheduling", id: null, action: "flagged", details: { label: `Scheduling note: ${key} time change — needs a schedule proposal`, followup: "routine_time_change", item: key, from: previousTime, to: it.new_time ?? null, relative: it.details ?? null, affected_medications: anchored, note } }));
  return out;
}

const ENTITY_TYPE = { allergy: "allergy", medication: "medication", treatment: "treatment", diet: "dietary_restriction", condition: "condition", other: "clinical_note" };

function existingClinical(db, patientId, type, key) {
  if (!key) return [];
  const like = `%${key}%`;
  const q = {
    allergy: ["allergies", "SELECT id, substance AS label, reaction AS extra FROM allergies WHERE patient_id = ? AND record_status != 'inactive' AND lower(substance) LIKE ?", [patientId, like]],
    medication: [
      "medications",
      "SELECT id, name AS label, sig AS extra FROM medications WHERE patient_id = ? AND record_status != 'inactive' AND (lower(name) LIKE ? OR lower(COALESCE(generic_name,'')) LIKE ?)",
      [patientId, like, like],
    ],
    diet: ["dietary_restrictions", "SELECT id, description AS label, NULL AS extra FROM dietary_restrictions WHERE patient_id = ? AND record_status != 'inactive' AND lower(description) LIKE ?", [patientId, like]],
    condition: ["conditions", "SELECT id, name AS label, NULL AS extra FROM conditions WHERE patient_id = ? AND record_status != 'inactive' AND lower(name) LIKE ?", [patientId, like]],
  }[type];
  if (!q) return [];
  return plainAll(db.prepare(q[1]).all(...q[2])).map((r) => ({ ...r, table: q[0], citations: citationsFor(db, q[0], r.id) }));
}

function applyClinical(db, ctx, it, citationId) {
  const { patientId, logId } = ctx;
  const type = it.clinical_type ?? "other";
  const key = it.item ? norm(it.item) : null;
  const existing = existingClinical(db, patientId, type, key);
  const values = [{ value: it.quote, citation_id: citationId, source: "caregiver log" }];
  if (existing.length) for (const e of existing.slice(0, 3)) values.push({ value: [e.label, e.extra].filter(Boolean).join(" — "), citation_id: e.citations[0]?.citation_id ?? null, source: e.citations[0]?.document_title || e.citations[0]?.filename || "records" });
  else values.push({ value: "Not in the documented records", citation_id: null, source: "records" });
  const severity = type === "allergy" || type === "medication" ? "safety_critical" : "important";
  const what = { allergy: "an allergy", medication: "a medication change", treatment: "a treatment instruction", diet: "a diet instruction", condition: "a health condition", other: "clinical information" }[type];
  const description = `Caregiver log reports ${what}${it.item ? ` (${it.item})` : ""}: "${it.quote.slice(0, 300)}". Clinical records were not changed. Please confirm with the care manager or prescriber.`;
  const id = newId();
  db.prepare(
    `INSERT INTO discrepancies(id, patient_id, entity_type, entity_key, entity_id, field, description, severity, values_json, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?, 'open', ?)`,
  ).run(id, patientId, ENTITY_TYPE[type] ?? "clinical_note", key || `caregiver_log:${logId}`, existing[0]?.id ?? null, null, description, severity, toJson(values), nowIso());
  return [
    record(db, {
      logId,
      patientId,
      table: "discrepancies",
      id,
      action: "flagged",
      details: { label: `Flagged for the care manager: ${what}${it.item ? ` — ${it.item}` : ""} (records not changed)`, severity, clinical_type: type, item: it.item, notify: { kind: "discrepancy", severity: severity === "safety_critical" ? "warning" : "info" } },
    }),
  ];
}

function applyObservation(db, ctx, it, label = null) {
  return [
    record(db, {
      logId: ctx.logId,
      patientId: ctx.patientId,
      table: "care_manager_review",
      id: null,
      action: "flagged",
      details: { label: label ?? `Health observation noted for care manager review${it.item ? ` (${it.item})` : ""}`, quote: it.quote, notify: { kind: "general", severity: "info" } },
    }),
  ];
}

function applyIncident(db, ctx, it) {
  const { patientId, logId, caregiverId, nowLocal, rawText } = ctx;
  const clock = findClock(it.quote);
  const occurred = clock && clock <= nowLocal.slice(11, 16) ? `${nowLocal.slice(0, 10)}T${clock}` : nowLocal;
  const id = newId();
  const now = nowIso();
  db.prepare(
    `INSERT INTO incident_reports(id, patient_id, caregiver_id, occurred_at, type, location, description, actions_taken, injuries, notified_json, source_log_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, 'draft', ?, ?)`,
  ).run(id, patientId, caregiverId, occurred, it.incident_type ?? "other", it.location ?? null, rawText, null, it.injuries ?? null, null, logId, now, now);
  return [
    record(db, {
      logId,
      patientId,
      table: "incident_reports",
      id,
      action: "created",
      details: { label: `Draft incident report created (${String(it.incident_type ?? "other").replace("_", " ")}) — review and finalize it`, incident_type: it.incident_type, notify: { kind: "general", severity: "warning" } },
    }),
  ];
}

// ---------------------------------------------------------------- orchestration
/**
 * Classify, extract and apply one caregiver log entry. The entry row must already exist.
 * @param {object} p
 * @param {object} p.ctx           tool context (db, caregiverId, patientId, patient, timezone, services)
 * @param {string} p.logId
 * @param {string} p.text          the verbatim entry
 * @param {Function|null} p.extract  extractStructured-compatible function, or null for rules only
 * @param {string} p.system         system prompt for the extraction
 */
export async function processLogEntry({ ctx, logId, text, extract, system }) {
  const { db, patientId, caregiverId } = ctx;
  let extraction = null;
  let classifiedBy = "rules";
  let modelNote = null;
  if (extract) {
    try {
      const r = await extract({ system, content: `<log_entry>\n${text}\n</log_entry>`, schema: ExtractionSchema, maxTokens: 4000 });
      extraction = r?.data ?? null;
      if (extraction) classifiedBy = "model";
    } catch (e) {
      // The real error stays in the server log; the entry and the caregiver only see a generic note.
      console.error("[logs] model classification failed; using keyword rules", e);
    }
  }
  // Fail closed: when the model was supposed to classify the entry but couldn't, the keyword rules
  // may miss something clinical, so the entry always goes to a person for review.
  const modelFailed = Boolean(extract) && !extraction;
  if (modelFailed) modelNote = "Automatic classification was unavailable; keyword rules were used and the entry was sent for review.";
  if (!extraction) {
    const medNames = plainAll(db.prepare("SELECT name FROM medications WHERE patient_id = ? AND record_status != 'inactive'").all(patientId))
      .map((r) => r.name.split(/\s+/)[0])
      .filter((n) => n && n.length >= 4);
    extraction = ruleExtract(text, { medNames });
  }
  const clean = sanitizeExtraction(extraction, text);
  // An accidental excess or wrong medicine is always a medication-error incident, whatever the model said.
  if (medicationExcess(text) && !clean.items.some((i) => i.kind === "incident")) {
    const ruleIncident = ruleExtract(text).items.find((i) => i.kind === "incident");
    if (ruleIncident) {
      clean.items.unshift({ ...ruleIncident, quote_verified: verifyQuote(text, ruleIncident.quote).verified });
      clean.category = "incident";
    }
  }
  const tz = ctx.patient?.timezone || ctx.timezone || "America/New_York";
  const now = localNow(tz);
  const applyCtx = { patientId, logId, caregiverId, nowLocal: now.local, rawText: text };

  const actions = [];
  const events = [];
  // A helper (grandparent, relative, support worker) proposes; the parent who owns the profile decides.
  const helper = isHelper(db, caregiverId, patientId);
  transaction(db, () => {
    let incidentMade = false;
    for (const it of clean.items) {
      const cite = () => createCitation(db, { patientId, caregiverLogId: logId, quote: it.quote }).id;
      switch (it.kind) {
        case "preference":
          actions.push(...(helper ? proposeProfileUpdate(db, applyCtx, it, cite()) : applyPreference(db, applyCtx, it, cite())));
          break;
        case "routine_time":
          actions.push(...(helper ? proposeProfileUpdate(db, applyCtx, it, cite()) : applyRoutine(db, applyCtx, it, cite())));
          break;
        case "clinical":
          actions.push(...applyClinical(db, applyCtx, it, cite()));
          break;
        case "health_observation":
          actions.push(...applyObservation(db, applyCtx, it));
          break;
        case "incident":
          if (!incidentMade) actions.push(...applyIncident(db, applyCtx, it));
          incidentMade = true;
          break;
        case "event":
          events.push(it);
          break;
        default:
          actions.push(record(db, { logId, patientId, table: "caregiver_logs", id: logId, action: "none", details: { label: it.kind === "request" ? "Patient request noted" : "Noted in the log", kind: it.kind } }));
      }
    }
    if (modelFailed) actions.push(...applyObservation(db, applyCtx, { quote: text.slice(0, 500), item: null }, "Automatic review was unavailable. Please read this entry."));
  });

  // Events become schedule proposals (approval required) when scheduling is available.
  for (const it of events) actions.push(await proposeEvent(ctx, { logId, it, today: now.date }));

  // A medication error always needs a person to look at it, and so does an entry the model couldn't classify.
  const flagged =
    modelFailed ||
    actions.some(
      (a) =>
        (a.action === "flagged" && (a.target_table === "discrepancies" || a.target_table === "care_manager_review")) ||
        (a.target_table === "incident_reports" && a.details?.incident_type === "medication_error"),
    );
  db.prepare("UPDATE caregiver_logs SET category = ?, structured_json = ?, status = ?, processed_at = ? WHERE id = ?").run(
    clean.category,
    toJson({ summary: clean.summary, classified_by: classifiedBy, items: clean.items, model_note: modelNote }),
    flagged ? "needs_review" : "processed",
    nowIso(),
    logId,
  );

  // Notifications (D2) for anything the care manager or caregiver must look at.
  for (const a of actions) {
    if (!a.details?.notify) continue;
    await tryNotify({
      db,
      caregiverId,
      patientId,
      kind: a.details.notify.kind,
      title: a.details.label,
      body: `From a caregiver log entry. Open the caregiver log for details.`,
      severity: a.details.notify.severity,
      dedupeKey: `log:${logId}:${a.id}`,
      related: { table: a.target_table === "incident_reports" || a.target_table === "discrepancies" ? a.target_table : "caregiver_logs", id: a.target_id ?? logId },
    });
  }

  return {
    category: clean.category,
    summary: clean.summary,
    classified_by: classifiedBy,
    model_note: modelNote,
    actions,
    incident_report_id: actions.find((a) => a.target_table === "incident_reports" && a.action === "created")?.target_id ?? null,
    scheduling_followups: actions.filter((a) => a.target_table === "scheduling" || a.target_table === "schedule_proposals").map((a) => a.details),
  };
}

async function proposeEvent(ctx, { logId, it, today }) {
  const { db, patientId } = ctx;
  const resolved = resolveDatePhrase(it.date_text ?? it.quote, today) ?? resolveDatePhrase(it.quote, today);
  const who = it.item ? it.item.toLowerCase() : null;
  const isVisit = it.details === "visit" || /daughter|son|grand|sister|brother|niece|nephew|friend|neighbo|husband|wife|family|cousin|pastor|priest|aunt|uncle/.test(who ?? "");
  const title = isVisit ? `Visit from ${who ?? "family"}` : cap(it.item ?? "Outing");
  const category = isVisit ? "companionship" : /dentist|doctor|podiatrist|appointment|check/.test(who ?? "") ? "appointment" : "recreation";
  const base = { label: null, followup: "event", title, category, date: resolved?.date ?? null, date_text: it.date_text ?? resolved?.phrase ?? null, quote: it.quote };
  if (!resolved || resolved.date < today) {
    return record(db, { logId, patientId, table: "scheduling", id: null, action: "flagged", details: { ...base, label: `Scheduling note: ${title}${it.date_text ? ` (${it.date_text})` : ""} — date unclear, add it to the schedule manually` } });
  }
  const timeAssumed = !it.event_time;
  const time = it.event_time ?? dayPart(it.quote)?.default ?? "14:00";
  const startAt = `${resolved.date}T${time}`;
  const r = await createScheduleProposal(
    { db, caregiverId: ctx.caregiverId, patientId, timezone: ctx.timezone, services: ctx.services },
    {
      reason: `From a caregiver log entry: "${it.quote.slice(0, 200)}"${timeAssumed ? ` (time not stated; ${time} is a placeholder to adjust before approving)` : ""}`,
      operations: [{ kind: "add", title, category, start_at: startAt, date: resolved.date, time, duration_minutes: 60, notes: `From caregiver log${timeAssumed ? " (time not stated)" : ""}`, constraint_type: "flexible" }],
      preferred: ["assistant", "scheduling"],
    },
  );
  if (r.ok)
    return record(db, {
      logId,
      patientId,
      table: "schedule_proposals",
      id: r.proposal_id,
      action: "proposed",
      details: { ...base, start_at: startAt, time_assumed: timeAssumed, via: r.via, label: `Schedule proposal: ${title}, ${formatLocal(startAt)}${timeAssumed ? " (time not stated)" : ""} — approve or reject it` },
    });
  base.error = r.error?.message ?? "proposal failed";
  return record(db, {
    logId,
    patientId,
    table: "scheduling",
    id: null,
    action: "flagged",
    details: { ...base, start_at: startAt, time_assumed: timeAssumed, label: `Scheduling note: ${title} on ${formatLocal(resolved.date)} — not added automatically (${base.error})` },
  });
}

async function tryNotify(args) {
  try {
    const mod = await import("../notifications/index.js");
    if (typeof mod.notify === "function") await mod.notify(args);
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND") console.warn(`[logs] notification failed: ${e?.message}`);
  }
}

// ---------------------------------------------------------------- reads
export function shapeLog(db, row, tz) {
  const structured = parseJson(row.structured_json, null);
  const extractions = plainAll(db.prepare("SELECT * FROM log_extractions WHERE log_id = ? ORDER BY created_at, rowid").all(row.id)).map((e) => ({
    id: e.id,
    target_table: e.target_table,
    target_id: e.target_id,
    action: e.action,
    details: parseJson(e.details_json, null),
    label: parseJson(e.details_json, null)?.label ?? null,
  }));
  return {
    id: row.id,
    created_at: row.created_at,
    local_datetime: localNow(tz, new Date(row.created_at)).local,
    raw_text: row.raw_text,
    input_mode: row.input_mode,
    category: row.category,
    status: row.status,
    summary: structured?.summary ?? null,
    classified_by: structured?.classified_by ?? null,
    model_note: structured?.model_note ?? null,
    extractions,
    incident_report_id: extractions.find((e) => e.target_table === "incident_reports")?.target_id ?? null,
    citation: { citation_id: `log:${row.id}`, document_id: null, filename: null, page: null, quote: row.raw_text.slice(0, 300), verified: true, url: `/logs?entry=${row.id}`, caregiver_log_id: row.id },
  };
}

export function getLogRow(db, patientId, logId) {
  return plain(db.prepare("SELECT * FROM caregiver_logs WHERE id = ? AND patient_id = ?").get(logId, patientId));
}
