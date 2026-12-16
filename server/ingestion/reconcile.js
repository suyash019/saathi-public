// Deterministic identity matching and value comparison used by persist.js.
// Identity: medication by generic/brand/name, allergy by substance, exercise by name,
// appointment by datetime + title, contact/provider by name. Comparison is conservative:
// numbers (doses, limits, reps, times) must match exactly; free text is "compatible" when one
// side's words are contained in the other's. Missing values never conflict.
import { normalizeText } from "../lib/util.js";

const NUMBER_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, half: 0.5 };
const isNil = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);

export const norm = (s) => normalizeText(s).replace(/[^\p{L}\p{N}%./ ]+/gu, " ").replace(/\s+/g, " ").trim();

const MED_NOISE = /\b(hcl|hydrochloride|sodium|potassium|calcium|magnesium|succinate|tartrate|besylate|maleate|er|xr|sr|dr|xl|cr|la|ec|ir|extended|delayed|immediate|release|tablets?|tabs?|capsules?|caps?|oral|solution|suspension|injection|pen|inhaler|patch|cream|ointment|drops?|auto|injectors?|chewable|enteric|coated|usp|mg|mcg|g|ml|units?|iu|meq|%)\b/g;

// First words too generic to identify a medication on their own ("vitamin d3" vs "vitamin b12").
const GENERIC_FIRST = new Set(["vitamin", "insulin", "calcium", "potassium", "magnesium", "iron", "fish", "omega", "multivitamin", "sodium", "zinc", "aspirin/dipyridamole"]);
// Brand, abbreviation and lay names -> one canonical generic key (prefix match on the cleaned name).
const MED_SYNONYMS = {
  senna: "sennosides", "senna s": "sennosides", sennosides: "sennosides", "senokot s": "sennosides", senokot: "sennosides",
  asa: "aspirin", apap: "acetaminophen", tylenol: "acetaminophen", paracetamol: "acetaminophen",
  cholecalciferol: "cholecalciferol", "vitamin d3": "cholecalciferol", "vitamin d": "cholecalciferol", d3: "cholecalciferol",
  glucophage: "metformin", zocor: "simvastatin", zestril: "lisinopril", prinivil: "lisinopril", glucotrol: "glipizide",
  epipen: "epinephrine", "epi pen": "epinephrine", auvi: "epinephrine", "adrenaclick": "epinephrine", oxycontin: "oxycodone", roxicodone: "oxycodone",
};

/** Identity keys for a medication (generic, brand, name), noise words and strengths removed. */
export function medicationKeys(m) {
  const keys = new Set();
  for (const v of [m.generic_name, m.brand_name, m.name]) {
    if (isNil(v)) continue;
    const k = norm(String(v).replace(/\(.*?\)/g, " "))
      .replace(/\d+(\.\d+)?\s*(mg|mcg|g|ml|units?|iu|meq|%)?/g, " ")
      .replace(MED_NOISE, " ")
      .replace(/[./-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!k) continue;
    keys.add(k);
    const first = k.split(" ")[0]; // "metformin" from "metformin hcl er"
    if (!GENERIC_FIRST.has(first) && first.length >= 4) keys.add(first);
    if (MED_SYNONYMS[first]) keys.add(MED_SYNONYMS[first]);
    for (const [alias, canon] of Object.entries(MED_SYNONYMS)) if (k === alias || k.startsWith(`${alias} `)) keys.add(canon);
  }
  return keys;
}
export const primaryMedKey = (m) => [...medicationKeys(m)].sort((a, b) => a.length - b.length)[0] || norm(m.name);

export const nameKey = (s) =>
  norm(s)
    .replace(/\b(dr|mr|mrs|ms|miss|md|do|np|pa|rn|lpn|pt|dpt|ot|otr|slp|phd|facp|cna|hha|jr|sr)\b\.?/g, " ")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
export const substanceKey = (s) => norm(s).replace(/\b(allergy|allergies|allergic to|intolerance)\b/g, " ").replace(/\s+/g, " ").trim();
export const exerciseKey = (s) => norm(s).replace(/\b(exercise|exercises)\b/g, " ").replace(/[./]/g, " ").replace(/\s+/g, " ").trim();
export const textKey = (s) => norm(s).replace(/[./]/g, " ").replace(/\s+/g, " ").trim();

const wordsToNumbers = (s) => String(s).replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|twelve|half)\b/gi, (w) => String(NUMBER_WORDS[w.toLowerCase()]));

const MASS = new Set(["mg", "mcg", "g", "unit", "ml", "meq", "%"]);
const COUNT = new Set(["tab", "cap", "puff", "drop", "patch", "injector", "auto"]);
function quantities(v) {
  const s = wordsToNumbers(norm(String(v).replace(/(\d),(\d{3})/g, "$1$2")))
    // "8.6/50 mg" (combination product) -> "8.6 mg / 50 mg"
    .replace(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|units?)\b/g, "$1 $3 / $2 $3")
    .replace(/(\d+)\s*\/\s*(\d+)\s*(tab|cap)/g, (_, a, b, u) => `${Number(a) / Number(b)} ${u}`);
  return [...s.matchAll(/(\d+(?:\.\d+)?)\s*([a-z%]+)?/g)].map((m) => {
    let n = Number(m[1]);
    let u = unitKey(m[2] || "");
    if (u === "g") [n, u] = [n * 1000, "mg"];
    if (u === "mcg") [n, u] = [n / 1000, "mg"];
    return { n: Math.round(n * 1e6) / 1e6, u };
  });
}
/**
 * Dose/strength equality: compares the first mass/volume quantity when both state one
 * ('8.6 mg' ~ '8.6 mg sennosides / 50 mg docusate'), else the first tablet/capsule count.
 * Values with no comparable quantity are treated as compatible (missing is not a conflict).
 */
const WORD_QTY = { one: 1, two: 2, three: 3, four: 4, half: 0.5, "one-half": 0.5, "one half": 0.5 };
/** Count of dose units stated in a dose ("2 tablets" -> 2, "half of a 5 mg tablet" -> 0.5), or null. */
export function doseCount(v) {
  const m = /(?<![\d,.])(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?|one-half|one half|one|two|three|four|half)\s*(?:of\s+an?\s+(?:[\d.]+\s*(?:mg|mcg|g)\s+)?)?(tablet|tab|capsule|cap|pill|puff|drop|patch|auto-injector|injector|spray)s?\b/i.exec(String(v ?? ""));
  if (!m) return null;
  const raw = m[1].toLowerCase();
  const n = WORD_QTY[raw] ?? (raw.includes("/") ? Number(raw.split("/")[0]) / Number(raw.split("/")[1]) : Number(raw));
  return Number.isFinite(n) ? n : null;
}

export function quantityEqual(a, b) {
  if (isNil(a) || isNil(b)) return true;
  // A stated count of dose units decides when both give one ("half of a 5 mg tablet" ~ "2.5 mg (1/2 tablet)").
  const ca0 = doseCount(a);
  const cb0 = doseCount(b);
  if (ca0 !== null && cb0 !== null) return ca0 === cb0;
  const qa = quantities(a);
  const qb = quantities(b);
  // Compare the first quantities that share a unit ('25 mcg (1,000 units)' ~ '1,000 units');
  // quantities in different units ('25 mcg' vs '1,000 units') cannot be compared, so no conflict.
  const shared = [...new Set(qa.filter((q) => MASS.has(q.u)).map((q) => q.u))].find((u) => qb.some((q) => q.u === u));
  if (shared) return qa.find((q) => q.u === shared).n === qb.find((q) => q.u === shared).n;
  if (qa.some((q) => MASS.has(q.u)) && qb.some((q) => MASS.has(q.u))) return true;
  const ca = qa.find((q) => COUNT.has(q.u));
  const cb = qb.find((q) => COUNT.has(q.u));
  if (ca && cb) return ca.n === cb.n;
  if (!qa.length && !qb.length) return textCompatible(a, b);
  return true;
}

/** Numeric signature of a quantity string: '500 mg' / '500mg' -> '500mg'; '1 tablet' -> '1tablet'. */
export function quantitySig(v) {
  if (isNil(v)) return null;
  const s = wordsToNumbers(norm(String(v).replace(/(\d),(\d{3})/g, "$1$2")));
  const parts = [...s.matchAll(/(\d+(?:\.\d+)?)\s*([a-z%]+)?/g)].map((m) => `${Number(m[1])}${unitKey(m[2] || "")}`);
  return parts.length ? parts.join("+") : s.replace(/\s+/g, "");
}
function unitKey(u) {
  if (/^(tab|tablet)/.test(u)) return "tab";
  if (/^auto/.test(u)) return "injector";
  if (/^cap/.test(u)) return "cap";
  if (/^(unit|u|iu)s?$/.test(u)) return "unit";
  if (/^mls?$/.test(u)) return "ml";
  if (/^(puff)s?$/.test(u)) return "puff";
  if (/^(drop|gtt)s?$/.test(u)) return "drop";
  return u;
}

// Times-per-day patterns, most specific first (the first match wins, so "twice daily" is not "daily").
const PER_DAY = [
  [/\b(q\.?i\.?d\.?|4 times (a|per|each) day|4 times daily|every 6 hours|q6h)\b/, "4/d"],
  [/\b(t\.?i\.?d\.?|3 times (a|per|each) day|3 times daily|every 8 hours|q8h)\b/, "3/d"],
  [/\b(b\.?i\.?d\.?|twice (a|per|each) day|twice daily|2 times (a|per|each) day|2 times daily|every 12 hours|q12h)\b/, "2/d"],
  [/\b(q\.?\s?d\.?|once (a|per|each) day|once daily|daily|every day|1 time (a|per|each) day|1 time daily|every morning|every evening|each day)\b/, "1/d"],
];
const OTHER_FREQ = [
  [/\b(q\.?h\.?s\.?|at bedtime|nightly|every night)\b/, "hs"],
  [/\b(weekly|once (a|per) week|every week)\b/, "1/w"],
  [/\b(prn|as needed)\b/, "prn"],
];
/** Normalized frequency: 'BID' ~ 'twice daily' ~ 'two times a day'. Unknown text stays as text. */
export function frequencySig(v) {
  if (isNil(v)) return null;
  const s = wordsToNumbers(norm(v));
  const hits = OTHER_FREQ.filter(([re]) => re.test(s)).map(([, k]) => k);
  const perDay = PER_DAY.find(([re]) => re.test(s));
  if (perDay && !(perDay[1] === "1/d" && hits.includes("hs"))) hits.push(perDay[1]);
  if (hits.length) return [...new Set(hits)].sort().join("|");
  const every = s.match(/every (\d+) hours?/);
  if (every) return `q${every[1]}h`;
  return s;
}

const ROUTES = [
  [/\b(po|p\.o\.|by mouth|oral|orally)\b/, "oral"],
  [/\b(sl|sublingual|under the tongue)\b/, "sublingual"],
  [/\b(sc|subq|sub-q|subcutaneous|subcutaneously)\b/, "subcutaneous"],
  [/\b(im|intramuscular)\b/, "intramuscular"],
  [/\b(topical|topically|to skin|apply)\b/, "topical"],
  [/\b(inhaled|inhalation|inhale)\b/, "inhaled"],
  [/\b(ophthalmic|eye|in eye|each eye)\b/, "ophthalmic"],
  [/\b(transdermal|patch)\b/, "transdermal"],
];
export function routeSig(v) {
  if (isNil(v)) return null;
  const s = norm(v);
  for (const [re, k] of ROUTES) if (re.test(s)) return k;
  return s;
}
/** Routes conflict only when both name a recognized route ("oral" vs "intramuscular"). */
export function routeEqual(a, b) {
  if (isNil(a) || isNil(b)) return true;
  const known = (v) => ROUTES.find(([re]) => re.test(norm(v)))?.[1] ?? null;
  const ka = known(a);
  const kb = known(b);
  return !ka || !kb || ka === kb;
}

/** Times signature for medications: sorted 'HH:MM' or 'anchor±offset'. */
export function timesSig(times) {
  if (!Array.isArray(times) || !times.length) return null;
  return times
    .map((t) => (t.time_of_day ? t.time_of_day : `${t.meal_anchor}${t.offset_minutes ? (t.offset_minutes > 0 ? "+" : "") + t.offset_minutes : ""}`))
    .sort()
    .join(",");
}

const tokens = (v) => new Set(norm(wordsToNumbers(v)).split(" ").filter((t) => t && !["a", "an", "the", "and", "of", "with", "to", "or"].includes(t)));
/** Free text compatibility: equal, or one side's words are a subset of the other's. */
export function textCompatible(a, b) {
  if (isNil(a) || isNil(b)) return true;
  const ta = tokens(a);
  const tb = tokens(b);
  const sub = (x, y) => [...x].every((t) => y.has(t));
  return sub(ta, tb) || sub(tb, ta);
}

export const numEqual = (a, b) => isNil(a) || isNil(b) || Number(a) === Number(b);
export const sigEqual = (fn) => (a, b) => isNil(a) || isNil(b) || fn(a) === fn(b);
export const phoneSig = (v) => (isNil(v) ? null : String(v).replace(/\D/g, "").slice(-10));

/**
 * Differences between an existing row and incoming values over comparable fields.
 * @param {object} existing  DB row (plus virtual fields like `times`)
 * @param {object} incoming
 * @param {Record<string,(a:any,b:any)=>boolean>} comparators  field -> equal?
 * @returns {{field:string, existing:any, incoming:any}[]}
 */
export function diffFields(existing, incoming, comparators) {
  const out = [];
  for (const [field, eq] of Object.entries(comparators)) {
    const a = existing[field];
    const b = incoming[field];
    if (isNil(a) || isNil(b)) continue;
    if (!eq(a, b)) out.push({ field, existing: a, incoming: b });
  }
  return out;
}

export const MED_COMPARE = {
  strength: quantityEqual,
  dose: quantityEqual,
  frequency_text: sigEqual(frequencySig),
  route: routeEqual,
  times: (a, b) => isNil(a) || isNil(b) || timesSig(a) === timesSig(b),
};
export const ALLERGY_COMPARE = { reaction: textCompatible, severity: textCompatible };
export const DIET_COMPARE = { limit_value: numEqual, limit_min: numEqual, limit_unit: (a, b) => isNil(a) || isNil(b) || norm(a).replace(/s$/, "") === norm(b).replace(/s$/, "") };
export const EXERCISE_COMPARE = { sets: numEqual, reps: numEqual, hold_seconds: numEqual, times_per_day: numEqual, duration_minutes: numEqual, days_per_week: numEqual };
const firstSegment = (v) => String(v).split(/[;(,]/)[0];
// Relationship wording varies by context ("Daughter; health care agent", "author of the note"), so only
// the phone number is compared; a different number for the same person is worth confirming.
export const CONTACT_COMPARE = { phone: sigEqual(phoneSig) };
export const relationshipCompatible = (a, b) => isNil(a) || isNil(b) || textCompatible(firstSegment(a), firstSegment(b));

/** Same thing described in two places: equal text, or the shorter (2+ words) contained in the longer. */
export function textMatches(a, b) {
  if (isNil(a) || isNil(b)) return false;
  if (textKey(a) === textKey(b)) return true;
  const ta = tokens(a);
  const tb = tokens(b);
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  return small.size >= 2 && [...small].every((t) => big.has(t));
}
/** Significant-word overlap between two titles. */
export function sharesWord(a, b) {
  const STOPW = new Set(["check", "assist", "assistance", "help", "with", "and", "the", "daily", "care", "record", "task"]);
  const ta = [...tokens(a)].filter((t) => t.length >= 4 && !STOPW.has(t));
  const tb = tokens(b);
  return ta.some((t) => tb.has(t) || [...tb].some((u) => u.length >= 4 && (u.startsWith(t.slice(0, 5)) || t.startsWith(u.slice(0, 5)))));
}
export const PROVIDER_COMPARE = { phone: sigEqual(phoneSig) };

/** Dietary restriction identity: numeric kinds by kind + period, texture by kind, others by text. */
export function dietKey(d) {
  if (["carbohydrate", "sodium", "fluid", "calorie", "protein"].includes(d.kind)) return `${d.kind}:${d.limit_period || "any"}`;
  if (d.kind === "texture") return "texture";
  return `${d.kind}:${textKey(d.description)}${d.related_medication ? `:${primaryMedKey({ name: d.related_medication })}` : ""}`;
}

/** Display value for a discrepancy entry. */
export function displayValue(fields, row) {
  return fields
    .map((f) => {
      const v = row[f];
      if (isNil(v)) return null;
      if (f === "times") return `times ${timesSig(v)}`;
      return `${f.replace(/_/g, " ")}: ${v}`;
    })
    .filter(Boolean)
    .join("; ");
}
