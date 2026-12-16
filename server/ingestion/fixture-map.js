// Maps fixture-manifest facts ({ fact_id, entity, page, quote, fields }) into the extraction schema.
//
// Entity and field names follow the canonical profile (tools/docgen/canonical/maya.json): entities
// such as medication, allergy, diet, appointment, care_task, household_task, routine, monitoring,
// exercise, physical_therapy, functional_status, contact, provider, caregiver/caregiver_schedule.
// The fact_id prefix/slug (e.g. 'diet.sodium_2000', 'caregiver.break') disambiguates kinds the way
// a reader would from the document's own heading. Only values stated in the fact are used; the
// verbatim quote is the source for every item. Common aliases are accepted for other packets.
import { DEMOGRAPHIC_FIELDS, MEAL_ANCHORS, PREFERENCE_CATEGORIES } from "./schema.js";

// ---------------------------------------------------------------- value helpers
export const isNil = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
export function pick(f, ...names) {
  for (const n of names) if (!isNil(f?.[n])) return f[n];
  return null;
}
export const asStr = (v) =>
  isNil(v) ? null : Array.isArray(v) ? v.map(asStr).filter(Boolean).join("; ") : typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k.replace(/_/g, " ")}: ${asStr(x)}`).join("; ") : String(v);
export function asNum(v) {
  if (isNil(v)) return null;
  if (typeof v === "number") return v;
  const m = String(v).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}
export const asInt = (v) => {
  // A stated range ("5-10") is not a single number: keep it out of numeric fields.
  if (typeof v === "string" && /\d\s*(?:-|–|to)\s*\d/.test(v)) return null;
  const n = asNum(v);
  return n === null ? null : Math.round(n);
};
export function asBool(v) {
  if (isNil(v)) return null;
  if (typeof v === "boolean") return v;
  return /^(y|yes|true|1|x)$/i.test(String(v).trim());
}
export const asList = (v) => (isNil(v) ? [] : Array.isArray(v) ? v.map(asStr).filter(Boolean) : String(v).split(/;\s*/).filter(Boolean));
/** '45-60' -> [45, 60]; 2000 -> [null, 2000]. */
export function range(v) {
  if (isNil(v)) return [null, null];
  if (typeof v === "number") return [null, v];
  const m = String(v).replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/);
  if (m) return [Number(m[1]), Number(m[2])];
  return [null, asNum(v)];
}

/** '8:00 AM' / '08:00' / '20:00' / 'noon' -> 'HH:MM' (null when ambiguous). */
export function parseTime(v) {
  if (isNil(v)) return null;
  const s = String(v).trim().toLowerCase();
  if (s === "noon") return "12:00";
  if (s === "midnight") return "00:00";
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.[0];
  if (!m[2] && !ap) return null;
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
/** All HH:MM clock times written in a string or list. */
export function timesIn(v) {
  if (isNil(v)) return [];
  if (Array.isArray(v)) return v.flatMap(timesIn);
  return [...String(v).matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)].map((m) => `${m[1].padStart(2, "0")}:${m[2]}`);
}
/** 'HH:MM-HH:MM' -> [start, end] */
export function timeRange(v) {
  const m = String(v ?? "").match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*(?:-|–|to)\s*([01]?\d|2[0-3]):([0-5]\d)\b/);
  return m ? [`${m[1].padStart(2, "0")}:${m[2]}`, `${m[3].padStart(2, "0")}:${m[4]}`] : [null, null];
}

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** ['Mon','Wed'] | 'Mon-Fri' | 'weekdays' | [1,3] -> [0..6] (null = every day / unknown). */
export function parseDays(v) {
  if (isNil(v)) return null;
  if (Array.isArray(v)) {
    if (v.some((x) => /^(daily|every day|everyday)$/i.test(String(x).trim()))) return null;
    const out = v.flatMap((x) => (typeof x === "number" ? [x] : parseDays(x) || []));
    return out.length ? [...new Set(out)].filter((d) => d >= 0 && d <= 6).sort() : null;
  }
  if (typeof v === "number") return v >= 0 && v <= 6 ? [v] : null;
  const s = String(v).toLowerCase().trim();
  if (/^(daily|every day|everyday|all days|7 days)/.test(s)) return null;
  if (s.includes("weekday")) return [1, 2, 3, 4, 5];
  if (s.includes("weekend")) return [0, 6];
  const rng = s.match(/^([a-z]{3})[a-z]*\s*(?:-|–|to|through)\s*([a-z]{3})[a-z]*$/);
  if (rng) {
    const a = DAY_NAMES.indexOf(rng[1]);
    const b = DAY_NAMES.indexOf(rng[2]);
    if (a >= 0 && b >= 0) {
      const out = [];
      for (let d = a; ; d = (d + 1) % 7) {
        out.push(d);
        if (d === b) break;
      }
      return out.sort();
    }
  }
  const found = s
    .split(/[\s,/&;]+/)
    .filter((t) => t && t !== "and")
    .map((t) => DAY_NAMES.indexOf(t.slice(0, 3)))
    .filter((d) => d >= 0);
  return found.length ? [...new Set(found)].sort() : null;
}

export function parseDate(v) {
  if (isNil(v)) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return /^\d{4}$/.test(s) ? s : null;
}

export function enumOr(v, allowed, fallback) {
  if (isNil(v)) return fallback;
  const k = String(v).toLowerCase().trim().replace(/[\s-]+/g, "_");
  return allowed.includes(k) ? k : fallback;
}
const human = (slug) => {
  const s = String(slug || "").replace(/[._]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
};
const firstClause = (v) => (isNil(v) ? null : String(asStr(v)).split(/[;.]/)[0].trim() || null);

const STRENGTH_RE = /(\d[\d,.]*(?:\s*\/\s*\d[\d,.]*)?\s*(?:mg|mcg|g|units?|mL|%|meq)(?:\s*\/\s*(?:\d[\d,.]*\s*)?(?:mg|mL|actuation|dose))?)/i;

function frequencyEnum(v) {
  const s = String(v ?? "").toLowerCase();
  if (!s) return null;
  if (/as needed|prn/.test(s)) return "as_needed";
  if (/weekly|every week|once a week|per week|monday|tuesday|wednesday|thursday|friday|saturday|sunday/.test(s)) return "weekly";
  if (/daily|a day|every day|each day|twice|once|nightly|every morning|every evening/.test(s)) return "daily";
  return null;
}

// ---------------------------------------------------------------- care task classification
const EXCLUDED_TASK = /\b(medication|medicine|meds?|pill reminder|breakfast|lunch|supper|dinner|snacks?|meal|exercise|therapy|walks?|icing|ice and elevate|elevat|appointment|escort|caregiver break|night availability)\b/i;
export function taskCategory(text, slug = "") {
  const s = `${slug} ${text}`.toLowerCase();
  if (/glucose|blood pressure|\bbp\b|weight|bowel|fluids|hydration|temperature|incision|pain score|vital/.test(s)) return "monitoring";
  if (/grocer|pharmacy|refill|errand|shopping|pick ?up/.test(s)) return "errand";
  if (/companion|conversation|visit with|video call|tablet/.test(s)) return "companionship";
  if (/recreation|puzzle|garden|music|reading club|hobby|crossword|\bpark\b|playground/.test(s)) return "recreation";
  if (/laundry|housekeep|clean|trash|recycl|plant|water the|mail|organizer|supplies|pendant|vacuum|dishes|linens/.test(s)) return "household";
  if (/bath|shower|dress|toilet|groom|get-up|get up|assist|routine|hygiene|skin|oral care|hair/.test(s)) return "personal_care";
  return "other";
}
export function isExcludedCareTask(text) {
  const s = String(text ?? "").replace(/_/g, " ");
  if (/\b(medication|medicine|med) reminders?\b|give (the )?medication|administer/i.test(s)) return true;
  if (/organizer|pendant|pharmacy|refill|supplies/i.test(s)) return false;
  return EXCLUDED_TASK.test(s);
}

const PREF_BY_SLUG = { bathing: "hygiene", hygiene: "hygiene", decision_making: "autonomy", autonomy: "autonomy", communication: "communication", comfort: "comfort", distress: "distress", sleep: "sleep", social: "social", culture: "culture", religion: "culture", entertainment: "entertainment", hobbies: "entertainment" };

function functionalDomain(slug, f) {
  const s = `${slug} ${pick(f, "domain", "instrument") ?? ""}`.toLowerCase();
  if (/katz|adl(?!_)|bathing|dressing|toileting|feeding|transferring|continence/.test(s) && !/lawton|iadl/.test(s)) return /continence/.test(s) ? "continence" : "adl";
  if (/lawton|iadl|telephone|shopping|food_prep|housekeeping|laundry|transport|medications|finances/.test(s)) return "iadl";
  if (/morse|fall/.test(s)) return "fall_risk";
  if (/cogn|mini_cog|memory|decision/.test(s)) return "cognition";
  if (/vision|hearing|sensory|glasses/.test(s)) return "sensory";
  if (/skin|incision|wound/.test(s)) return "skin";
  if (/mobility|gait|transfer|stairs|walk|dme|device/.test(s)) return "mobility";
  return "other";
}

// ---------------------------------------------------------------- the mapper
/** Map one manifest fact into [{ section, item }] entries of the extraction schema. */
export function mapFact(fact) {
  let e = String(fact.entity || "").toLowerCase().trim().replace(/[\s-]+/g, "_");
  if (e === "pt") e = "physical_therapy";
  if (e === "pt_exercise") e = "exercise";
  const f = fact.fields || {};
  const id = String(fact.fact_id || "");
  const [prefix, ...rest] = id.split(".");
  const slug = rest.join(".");
  const quote = String(fact.quote ?? "");
  const source = { page: Number.isInteger(fact.page) ? fact.page : asInt(fact.page), quote, section: null };
  const out = [];
  // `_key` (the manifest fact_id) lets persistence merge the same item named differently in two documents.
  const push = (section, item, key = id) => out.push({ section, item: { ...item, source, ...(key ? { _key: key } : {}) } });
  const skip = (reason) => Object.assign(out, { skipped: reason });

  // ---- patient demographics, code status
  if (e === "patient" || e === "demographics" || e === "payer") {
    if (/code_status/.test(slug) || (e === "patient" && pick(f, "value") && /code/i.test(slug))) {
      push("advance_directive", { code_status: asStr(pick(f, "value", "code_status")), directive_type: asStr(pick(f, "source")) ?? "Code status", details: asStr(pick(f, "detail", "cpr")) });
      return out;
    }
    const v = {
      full_name: pick(f, "full_name", "name", "legal_name"),
      first_name: pick(f, "first_name"),
      last_name: pick(f, "last_name"),
      preferred_name: pick(f, "preferred_name"),
      dob: parseDate(pick(f, "dob", "date_of_birth")),
      sex: pick(f, "sex", "gender"),
      pronouns: pick(f, "pronouns"),
      language: pick(f, "language", "primary_language"),
      phone: pick(f, "phone", "home", "mobile"),
      address: pick(f, "address") ?? (f.street ? [f.street, f.city, f.state, f.zip].filter(Boolean).join(", ") : null),
      living_situation: /living/.test(slug) ? quote : pick(f, "living_situation"),
      height: pick(f, "height"),
      weight: pick(f, "weight"),
      mrn: pick(f, "mrn", "medical_record_number"),
      payer: pick(f, "payer", "primary", "private_duty_care"),
    };
    if (/payer|insurance/.test(slug) || e === "payer") v.payer = pick(f, "primary", "payer", "private_duty_care");
    else v.payer = pick(f, "payer");
    for (const field of DEMOGRAPHIC_FIELDS) if (!isNil(v[field])) push("demographics", { field, value: asStr(v[field]) });
    return out;
  }
  if (e === "code_status") {
    push("advance_directive", { code_status: asStr(pick(f, "value", "code_status", "status")), directive_type: asStr(pick(f, "source")), details: [f.cpr, f.ventilation, f.transfer].filter(Boolean).join("; ") || null });
    return out;
  }
  if (e === "advance_directive") {
    const form = asStr(pick(f, "form", "type")) || human(slug);
    const details = [f.agent && `Agent: ${asStr(f.agent)}`, f.alternate_agent && `Alternate: ${asStr(f.alternate_agent)}`, f.scope && `Scope: ${asStr(f.scope)}`, (f.original_location || f.location) && `Location: ${asStr(f.original_location || f.location)}`, f.limitations && `Limitations: ${asStr(f.limitations)}`]
      .filter(Boolean)
      .join("; ");
    push("safety_precautions", { precaution: form, category: "advance_directive", details: details || null });
    return out;
  }

  // ---- clinical
  if (e === "condition" || e === "diagnosis") {
    push("conditions", { name: asStr(pick(f, "name", "diagnosis")) || human(slug), icd10: asStr(pick(f, "icd10", "icd_10", "code")), clinical_status: asStr(pick(f, "status", "clinical_status")), onset_date: parseDate(pick(f, "onset", "onset_date", "date")), notes: asStr(pick(f, "management", "notes")) });
    return out;
  }
  if (e === "history" || e === "medical_history") {
    if (/social/.test(slug)) return skip("social history is not a medical event");
    push("medical_history", {
      event: asStr(pick(f, "procedure", "event", "name")) || firstClause(pick(f, "summary")) || human(slug),
      event_date: parseDate(pick(f, "date", "admit_date", "event_date")),
      details: [pick(f, "summary"), f.surgeon && `Surgeon: ${f.surgeon}`, f.facility, f.complications && `Complications: ${f.complications}`, f.disposition, f.items && asStr(f.items), f.results && asStr(f.results)].filter(Boolean).map(asStr).join("; ") || null,
    });
    return out;
  }
  if (e === "allergy" || e === "allergen") {
    const sub = String(pick(f, "allergen", "substance", "name") ?? "");
    // A form that denies the allergy ("[X] No known allergies", "Penicillin: [X] No").
    if (f.allergy_listed === false || /no known/i.test(String(f.allergy_status ?? ""))) {
      const s = /no known allerg/i.test(String(f.allergy_status ?? "") + quote) ? "no_known_allergies" : /antibiot|penicillin|drug|medic/i.test(sub) ? "no_known_drug_allergies" : "no_known_food_allergies";
      push("allergy_statements", { statement: s });
      return out;
    }
    if (/^(none|nka|nkda|no known)/i.test(sub) || asBool(pick(f, "none", "nka"))) {
      push("allergy_statements", { statement: /drug|nkda|medication/i.test(sub) ? "no_known_drug_allergies" : /food/i.test(sub) ? "no_known_food_allergies" : "no_known_allergies" });
      return out;
    }
    push("allergies", {
      substance: sub || human(slug),
      category: enumOr(pick(f, "type", "category"), ["food", "medication", "environmental", "other"], "other"),
      reaction: asStr(pick(f, "reaction")),
      severity: asStr(pick(f, "severity")),
      notes: asStr(pick(f, "scope", "notes")),
    });
    return out;
  }
  if (["no_known_allergies", "allergy_statement", "nka", "nkda"].includes(e)) {
    const s = `${e} ${asStr(pick(f, "statement", "value")) ?? ""}`;
    push("allergy_statements", { statement: /drug|nkda/i.test(s) ? "no_known_drug_allergies" : /food/i.test(s) ? "no_known_food_allergies" : "no_known_allergies" });
    return out;
  }
  if (e === "medication" || e === "med") {
    const name = asStr(pick(f, "name", "medication", "generic_name")) || human(slug);
    const times = timesIn(pick(f, "times", "time"));
    const anchor = enumOr(pick(f, "meal_anchor"), MEAL_ANCHORS, null);
    const status = String(pick(f, "status_at_discharge", "status") ?? "").toLowerCase();
    push("medications", {
      name,
      generic_name: asStr(pick(f, "generic_name")),
      brand_name: asStr(pick(f, "brand_name")),
      strength: asStr(pick(f, "strength")) ?? name.match(STRENGTH_RE)?.[1] ?? null,
      dose: asStr(pick(f, "dose")),
      form: asStr(pick(f, "form")),
      route: asStr(pick(f, "route")),
      frequency_text: asStr(pick(f, "frequency")),
      sig: asStr(pick(f, "sig", "directions")),
      times: times.length ? [...new Set(times)].map((t) => ({ time_of_day: t, meal_anchor: null, offset_minutes: null, dose_text: null, days_of_week: null })) : anchor ? [{ time_of_day: null, meal_anchor: anchor, offset_minutes: asInt(pick(f, "anchor_offset_minutes")), dose_text: null, days_of_week: null }] : [],
      purpose: asStr(pick(f, "purpose", "indication")),
      prescriber: asStr(pick(f, "prescriber")),
      pharmacy: asStr(pick(f, "pharmacy")),
      start_date: parseDate(pick(f, "start_date")),
      end_date: parseDate(pick(f, "end_date")),
      discontinued_date: parseDate(pick(f, "discontinued_date")),
      discontinued_reason: asStr(pick(f, "discontinued_reason")),
      status: /stop|discontinu/.test(status) ? "discontinued" : /held|hold/.test(status) && !/resumed/.test(status) ? "held" : null,
      prn: asBool(pick(f, "prn")),
      prn_indication: asStr(pick(f, "prn_indication")),
      prn_min_interval_hours: asNum(pick(f, "prn_min_interval_hours")),
      prn_max_doses_per_day: asInt(pick(f, "prn_max_doses_per_day", "max_doses_per_day")),
      max_daily_dose: asStr(pick(f, "max_daily_dose")),
      food_instructions: asStr(pick(f, "food_instructions")),
      special_instructions: [pick(f, "special_instructions"), pick(f, "food_caution"), pick(f, "auxiliary_labels"), pick(f, "held_on_lab_day") && `Lab day: ${asStr(f.held_on_lab_day)}`, pick(f, "course"), pick(f, "prn_repeat_rule")].filter(Boolean).map(asStr).join("; ") || null,
      quantity_dispensed: asNum(pick(f, "quantity_dispensed", "quantity")),
      quantity_unit: null,
      refills_remaining: asInt(pick(f, "refills_remaining")),
      days_supply: asInt(pick(f, "days_supply")),
      last_fill_date: parseDate(pick(f, "last_fill_date", "fill_date")),
    });
    if (/^new/.test(status) || asBool(pick(f, "new_this_episode"))) {
      push("explicit_changes", { entity_type: "medication", entity_name: name, change_type: "started", field: null, old_value: null, new_value: null, effective_date: parseDate(pick(f, "start_date")), reason: null });
    }
    return out;
  }
  if (e === "diet" || e === "dietary_restriction") {
    const instr = asStr(pick(f, "instruction", "instructions", "restriction")) || quote;
    const rel = asStr(pick(f, "related_med"));
    const base = { description: instr, limit_value: null, limit_min: null, limit_unit: null, limit_period: null, related_medication: rel };
    if (!isNil(f.meal_carb_g_min) || !isNil(f.meal_carb_g_max) || !isNil(f.meal_carb_g)) {
      const [mn, mx] = !isNil(f.meal_carb_g) ? range(f.meal_carb_g) : [asNum(f.meal_carb_g_min), asNum(f.meal_carb_g_max)];
      push("dietary_restrictions", { ...base, kind: "carbohydrate", limit_min: mn, limit_value: mx, limit_unit: "g", limit_period: "meal" }, `${id}#meal`);
      const [smn, smx] = !isNil(f.snack_carb_g) ? range(f.snack_carb_g) : [asNum(f.snack_carb_g_min), asNum(f.snack_carb_g_max)];
      if (smn !== null || smx !== null) push("dietary_restrictions", { ...base, kind: "carbohydrate", limit_min: smn, limit_value: smx, limit_unit: "g", limit_period: "snack" }, `${id}#snack`);
      return out;
    }
    if (!isNil(f.limit_mg_per_day)) {
      push("dietary_restrictions", { ...base, kind: /sodium|salt/.test(slug + instr.toLowerCase()) ? "sodium" : "other", limit_value: asNum(f.limit_mg_per_day), limit_unit: "mg", limit_period: "day" });
      return out;
    }
    if (!isNil(f.texture) || /texture/.test(slug)) {
      push("dietary_restrictions", { ...base, kind: "texture", description: [f.texture && `${f.texture} texture`, f.liquids && `${f.liquids} liquids`].filter(Boolean).join(", ") || instr });
      return out;
    }
    if (!isNil(f.target_cups) || !isNil(f.target_cups_min) || /fluid/.test(slug)) {
      const [mn, mx] = !isNil(f.target_cups) ? range(f.target_cups) : [asNum(f.target_cups_min), asNum(f.target_cups_max)];
      push("dietary_restrictions", { ...base, kind: "fluid", limit_min: mn, limit_value: mx, limit_unit: mn !== null || mx !== null ? "cups" : null, limit_period: mn !== null || mx !== null ? "day" : null });
      return out;
    }
    if (!isNil(f.target_g_per_day)) {
      const [mn, mx] = range(f.target_g_per_day);
      push("dietary_restrictions", { ...base, kind: /protein/.test(slug) ? "protein" : "other", limit_min: mn, limit_value: mx, limit_unit: "g", limit_period: "day" });
      return out;
    }
    if (/meal_plan|sample|day_totals|menu/.test(slug) || !isNil(f.meals) || !isNil(f.day_totals)) return skip("sample menus are not restrictions");
    const kind = rel ? "medication_food" : /peanut|shellfish|allerg|cross_contact/.test(slug) || f.allergen ? "allergen_avoidance" : /sodium|salt/.test(slug) ? "sodium" : /carb/.test(slug) ? "carbohydrate" : "other";
    push("dietary_restrictions", { ...base, kind });
    return out;
  }
  if (e === "food_preference" || e === "food") {
    const p = String(pick(f, "preference", "kind") ?? "like").toLowerCase();
    push("food_preferences", { kind: /dislike|avoid/.test(p) ? "dislike" : "like", item: asStr(pick(f, "item", "food", "name")) || quote, details: asStr(pick(f, "notes", "details")) });
    return out;
  }

  // ---- therapy
  if (e === "exercise" || e === "pt_exercise") {
    push("exercises", {
      name: asStr(pick(f, "name")) || human(slug),
      description: asStr(pick(f, "position", "description")),
      sets: asInt(pick(f, "sets")),
      reps: asInt(pick(f, "reps")),
      hold_seconds: asInt(pick(f, "hold_seconds")),
      duration_minutes: asInt(pick(f, "duration_minutes")),
      times_per_day: asInt(pick(f, "times_per_day")),
      days_per_week: asInt(pick(f, "days_per_week")),
      assistance: asStr(pick(f, "assistance", "supervision")),
      equipment: asStr(pick(f, "equipment", "device")),
      precautions: null,
      instructions: [typeof f.duration_minutes === "string" ? `${f.duration_minutes} minutes` : null, pick(f, "schedule"), pick(f, "frequency_while_awake")].filter(Boolean).map(asStr).join("; ") || null,
    });
    // The document itself marks the exercise as changed or new (e.g. a PT progress note).
    const st = String(pick(f, "status") ?? "").toLowerCase();
    if (st === "changed" || st === "new") {
      const prev = Object.keys(f).find((k) => k.startsWith("previous_"));
      push("explicit_changes", {
        entity_type: "exercise",
        entity_name: asStr(pick(f, "name")) || human(slug),
        change_type: st === "new" ? "started" : "changed",
        field: prev ? prev.slice(9) : null,
        old_value: prev ? asStr(f[prev]) : null,
        new_value: prev ? asStr(f[prev.slice(9)]) : null,
        effective_date: parseDate(pick(f, "effective_date", "start_date")),
        reason: null,
      });
    }
    return out;
  }
  if (["physical_therapy_plan", "therapy", "pt_plan"].includes(e) || (e === "physical_therapy" && /^plan$/.test(slug))) {
    push("pt_plan", {
      therapist: null,
      organization: null,
      visit_frequency: asStr(pick(f, "frequency", "frequency_code")),
      start_date: parseDate(pick(f, "first_visit", "start_date", "evaluation_date")),
      end_date: parseDate(pick(f, "last_visit", "end_date")),
      precautions: [],
      goals: [],
    });
    return out;
  }
  if (e === "physical_therapy_precaution" || (e === "physical_therapy" && /precaution|weight_bearing|stairs/.test(slug))) {
    const items = asList(pick(f, "items")).length ? asList(f.items) : [asStr(pick(f, "instruction", "status")) || quote];
    push("pt_plan", { therapist: null, organization: null, visit_frequency: null, start_date: null, end_date: null, precautions: items, goals: [] });
    push("safety_precautions", { precaution: firstClause(pick(f, "instruction")) || human(slug), category: "physical_therapy", details: items.join("; ") });
    return out;
  }
  if (e === "exercise_schedule" || (e === "physical_therapy" && /hep_schedule|schedule/.test(slug))) {
    push("preferences", { category: "routine", item: "Home exercise sessions", details: [pick(f, "morning") && `Morning: ${f.morning}`, pick(f, "afternoon") && `Afternoon: ${f.afternoon}`, pick(f, "instruction")].filter(Boolean).map(asStr).join("; ") || quote, time_of_day: null });
    return out;
  }
  if (e === "therapy_instruction" || e === "physical_therapy") {
    // Icing, elevation, walker ambulation and similar home program items.
    const times = timesIn(pick(f, "times"));
    push("exercises", {
      name: human(slug),
      description: asStr(pick(f, "support", "device")),
      sets: null,
      reps: null,
      hold_seconds: null,
      duration_minutes: asInt(pick(f, "duration_minutes")),
      times_per_day: asInt(pick(f, "times_per_day")) ?? (times.length || null),
      days_per_week: null,
      assistance: asStr(pick(f, "assistance", "supervision")),
      equipment: asStr(pick(f, "device", "equipment")),
      precautions: null,
      instructions: [pick(f, "instruction"), pick(f, "when"), times.length ? `Documented times: ${times.join(", ")}` : null].filter(Boolean).map(asStr).join("; ") || quote,
    });
    return out;
  }

  // ---- function and safety
  if (["functional_status", "fall_risk_item", "fall_risk_score", "functional"].includes(e)) {
    const domain = e.startsWith("fall_risk") ? "fall_risk" : functionalDomain(slug, f);
    const item = asStr(pick(f, "item", "instrument")) || human(slug.replace(/^(katz|lawton|morse)_/, ""));
    push("functional_status", {
      domain,
      item: e === "fall_risk_score" ? `${asStr(f.instrument) ?? "Fall risk"} total` : e === "fall_risk_item" ? `${asStr(f.instrument) ?? "Fall risk"}: ${item}` : item,
      level: asStr(pick(f, "level", "risk_level", "response", "status", "interpretation", "assistance_level")),
      score: asNum(pick(f, "score", "total")),
      details: asStr(pick(f, "description", "detail", "device", "baseline")),
    });
    return out;
  }
  if (["safety", "safety_precaution", "home_safety_finding", "home_safety_recommendation", "durable_medical_equipment"].includes(e)) {
    const title = asStr(pick(f, "title", "summary")) ? firstClause(pick(f, "title", "summary")) : human(slug);
    const details = Object.entries(f)
      .filter(([k]) => !["title", "summary"].includes(k))
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${asStr(v)}`)
      .join("; ");
    push("safety_precautions", { precaution: title || quote, category: e.startsWith("home_safety") || e === "durable_medical_equipment" ? "home_safety" : slug.split("_")[0] || null, details: details || quote });
    return out;
  }

  // ---- schedule-shaping facts
  if (e === "appointment" || e === "appt") {
    const dates = Array.isArray(f.dates) && f.dates.length ? f.dates.map(parseDate).filter(Boolean) : [parseDate(pick(f, "date"))];
    const time = parseTime(pick(f, "time")) ?? timesIn(pick(f, "time"))[0] ?? null;
    const prep = [
      asStr(pick(f, "prep")),
      f.fasting_required ? `Fasting required${f.fast_start ? ` from ${f.fast_start}` : ""}${f.allowed_while_fasting ? `; allowed: ${asStr(f.allowed_while_fasting)}` : ""}` : null,
      f.hold_until_after_draw ? `Hold until after the blood draw: ${asStr(f.hold_until_after_draw)}` : null,
      f.after_draw ? `After the draw: ${asStr(f.after_draw)}` : null,
      f.arrive_by ? `Arrive by ${f.arrive_by}` : null,
      f.bring ? `Bring: ${asStr(f.bring)}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    const provider = asStr(pick(f, "provider", "provider_name"));
    const title = asStr(pick(f, "title", "type")) || firstClause(pick(f, "purpose")) || (f.tests ? `Lab tests: ${asStr(f.tests)}` : null) || (provider ? `Appointment with ${provider}` : human(slug));
    for (const date of dates) {
      push("appointments", {
        title,
        kind: asStr(pick(f, "type", "kind")),
        date,
        time,
        duration_minutes: asInt(pick(f, "duration_minutes")),
        location: asStr(pick(f, "location")),
        provider_name: provider,
        prep_instructions: prep || null,
        transport: asStr(pick(f, "transport")),
        notes: [pick(f, "purpose"), pick(f, "caregiver_role") && `Caregiver: ${asStr(f.caregiver_role)}`].filter(Boolean).map(asStr).join("; ") || null,
      }, dates.length > 1 ? `${id}#${date}` : id);
    }
    return out;
  }
  if (e === "monitoring" || e === "monitor") {
    const times = [...new Set(timesIn(pick(f, "times", "time")))];
    const freqText = asStr(pick(f, "frequency")) ?? "";
    const days = parseDays((freqText.match(/(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/gi) || []).join(" ")) ?? null;
    push("monitoring", {
      title: asStr(pick(f, "type", "title")) || human(slug),
      measure: human(slug),
      times,
      frequency: frequencyEnum(freqText) ?? (times.length ? "daily" : null),
      days_of_week: days,
      report_thresholds: [pick(f, "notify", "notify_physician"), pick(f, "low_glucose"), f.fever_threshold && `Fever ${f.fever_threshold}`, f.report_to && `Report to ${f.report_to}`, f.target && `Target ${asStr(f.target)}`].filter(Boolean).map(asStr).join("; ") || null,
      instructions: asStr(pick(f, "instruction")) || quote,
    });
    return out;
  }
  if (["care_task", "household_task", "task", "recurring_task", "care_requirement"].includes(e)) {
    const title = asStr(pick(f, "task", "title")) || human(slug);
    if (isExcludedCareTask(`${title} ${slug}`)) return skip("medications, meals, exercises, appointments and breaks are scheduled from their own records");
    const text = `${title} ${asStr(pick(f, "instruction")) ?? ""}`;
    const category = e === "household_task" ? (taskCategory(text, slug) === "errand" ? "errand" : "household") : taskCategory(text, slug);
    const [ws, we] = timeRange(pick(f, "times"));
    const times = ws ? [ws] : [...new Set(Array.isArray(f.canonical_times) ? f.canonical_times.map(parseTime).filter(Boolean) : timesIn(pick(f, "times", "time")))];
    const days = parseDays(pick(f, "canonical_days", "days"));
    const end = parseTime(pick(f, "end"));
    const base = {
      category,
      title,
      description: asStr(pick(f, "instruction")),
      frequency: days ? "weekly" : times.length || /daily/i.test(asStr(pick(f, "canonical_days", "days")) ?? "") ? "daily" : null,
      days_of_week: days,
      times_per_day: times.length > 1 ? times.length : null,
      duration_minutes: asInt(pick(f, "minutes_per_occurrence", "duration_minutes")),
      date: null,
      instructions: asStr(pick(f, "instruction")),
    };
    if (!times.length) push("care_tasks", { ...base, time_of_day: null, window_start: null, window_end: null });
    for (const t of times) push("care_tasks", { ...base, time_of_day: ws ? null : t, window_start: ws ?? (end ? t : null), window_end: we ?? (end ? end : null) }, `${id}#${t}`);
    return out;
  }
  if (e === "routine") {
    const meal = asStr(pick(f, "meal"));
    push("preferences", { category: "routine", item: meal ? meal[0].toUpperCase() + meal.slice(1) : asStr(pick(f, "instruction")) || quote, details: [f.end && `until ${f.end}`, f.days && `days: ${asStr(f.days)}`, f.carbohydrate_g && `${f.carbohydrate_g} g carbohydrate`].filter(Boolean).join("; ") || null, time_of_day: parseTime(pick(f, "time", "start")) });
    return out;
  }
  if (e === "preference" || e === "pref") {
    if (/^name$/.test(slug) && f.preferred_name) {
      push("demographics", { field: "preferred_name", value: asStr(f.preferred_name) });
      return out;
    }
    const cat = enumOr(pick(f, "category"), PREFERENCE_CATEGORIES, PREF_BY_SLUG[slug] ?? "other");
    push("preferences", { category: cat, item: asStr(pick(f, "summary")) || quote, details: [f.days && `days: ${asStr(f.days)}`, f.time_of_day && `time: ${asStr(f.time_of_day)}`].filter(Boolean).join("; ") || null, time_of_day: parseTime(pick(f, "time_of_day", "time")) });
    return out;
  }
  if (e === "handover_note" || e === "daily_note" || e === "school_note") {
    push("handover_notes", { note_date: parseDate(pick(f, "date", "note_date")), from_who: asStr(pick(f, "from", "from_who", "author")), item: asStr(pick(f, "item", "summary")) || quote, details: asStr(pick(f, "details")) });
    return out;
  }
  if (e === "care_goal" || e === "goal") {
    push("care_goals", { goal: asStr(pick(f, "goal")) || quote, measure: asStr(pick(f, "baseline", "measure")), target: asStr(pick(f, "target")), review_date: parseDate(pick(f, "target_date", "review_date")) });
    return out;
  }

  // ---- people
  if (e === "contact" || e === "emergency_contact") {
    const rel = asStr(pick(f, "relationship", "role"));
    const phones = [pick(f, "phone", "phone_mobile", "phone_home", "phone_work")].concat([f.phone_home, f.phone_work, f.phone_mobile].filter((p) => p && p !== pick(f, "phone", "phone_mobile", "phone_home", "phone_work")));
    push("emergency_contacts", {
      name: asStr(pick(f, "name")) || human(slug),
      relationship: rel,
      phone: asStr(phones[0]),
      alt_phone: asStr(phones[1]),
      email: asStr(pick(f, "email")),
      location: asStr(pick(f, "address", "location")),
      is_healthcare_proxy: rel && /health ?care (agent|proxy)/i.test(rel) && !/alternate/i.test(rel) ? true : null,
      priority: asInt(pick(f, "priority")),
      notes: [f.authorized_to_receive_health_information && "Authorized to receive health information", f.service, f.account && `Account ${f.account}`].filter(Boolean).map(asStr).join("; ") || null,
    });
    return out;
  }
  if (e === "provider" || e === "agency") {
    push("providers", {
      name: asStr(pick(f, "name")) || human(slug),
      role: asStr(pick(f, "role", "specialty")) ?? (e === "agency" ? "Home care agency" : null),
      organization: asStr(pick(f, "organization")),
      phone: asStr(pick(f, "phone")),
      fax: asStr(pick(f, "fax")),
      email: asStr(pick(f, "email")),
      address: asStr(pick(f, "address")),
    });
    return out;
  }
  if (e === "caregiver" || e === "caregiver_schedule") {
    // Live-in caregiver duty hours, daily break, sleep period, days off (service agreement / assignment sheet).
    const kind = /break/.test(slug) ? "break" : /sleep/.test(slug) ? "sleep" : /days_off|^off/.test(slug) ? "off" : /duty/.test(slug) ? "duty" : null;
    if (!kind) return skip("caregiver profile or relief coverage, not this caregiver's availability");
    const start = parseTime(pick(f, "start", "daily_break_start", "start_time"));
    const end = parseTime(pick(f, "end", "daily_break_end", "end_time"));
    const days = parseDays(pick(f, "days"));
    if (kind === "off" && f.off_from && f.off_until) {
      // "Off from Saturday 07:00 to Monday 07:00": one row per calendar day covered.
      const [d1, t1] = String(f.off_from).split(/\s+/);
      const [d2, t2] = String(f.off_until).split(/\s+/);
      const a = parseDays(d1)?.[0];
      const b = parseDays(d2)?.[0];
      const ta = parseTime(t1);
      const tb = parseTime(t2);
      if (a != null && b != null && ta && tb) {
        for (let d = a, first = true; ; d = (d + 1) % 7, first = false) {
          const last = d === b && !first;
          push("caregiver_schedule", { kind: "off", days_of_week: [d], date: null, start_time: first ? ta : "00:00", end_time: last ? tb : "23:59", notes: null });
          if (last || (!first && d === b)) break;
        }
        return out;
      }
    }
    push("caregiver_schedule", { kind, days_of_week: days, date: null, start_time: start ?? (kind === "off" ? "00:00" : null), end_time: end ?? (kind === "off" ? "23:59" : null), notes: null });
    return out;
  }
  return out;
}
