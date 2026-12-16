// Which medicine or allergy a message is about: matched by the record's NAME (baclofen, metformin,
// penicillin, kiwi), never by words every record shares ("tablet", "allergy", "mg"). Used by the guard
// answer, the short reply and the text draft, so all three quote the same record or none.
//
//   namedRecords(kind, rows, text) -> { named: rows the message names, missing: a name it gives that no
//                                       record has (or null), general: true when it names nothing }
import { normalizeText } from "../lib/util.js";

/** The words that name a record: the medicine's first word ("Metformin 500 mg tablet" -> metformin), or the allergen ("Kiwi fruit" -> kiwi). */
export function recordKeys(kind, row) {
  const text = kind === "medicine" ? String(row.name ?? row.text?.split(":")[0] ?? "") : String(row.substance ?? row.text?.replace(/^Allergy:\s*/i, "").split("(")[0] ?? "");
  const words = normalizeText(text).split(/[^a-z]+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  return kind === "medicine" ? words.slice(0, 1) : words.slice(0, 2);
}

const stem = (w) => w.replace(/(?:ies)$/, "y").replace(/(?:es|s)$/, "");

// Words that never name a medicine or an allergen, whatever is next to them.
const GENERIC = new Set(
  ("tablet tablets pill pills dose doses dosing mg mcg ml medicine medicines medication medications meds med drug drugs capsule capsules liquid syrup injection " +
    "extra more another second double half full usual regular normal evening morning night nightly tonight today tomorrow bedtime dinner breakfast lunch supper snack " +
    "allergy allergies allergic food foods anything something everything nothing his her their the this that these those them him she they some any all " +
    "give gave giving have has had take took taking skip skipping stop stopping change increase decrease raise lower move missed miss last first next one two three " +
    "now later earlier time times still again really very just also only fussy tired stiff sore pain sleep sleepy upset because since since please okay fine safe " +
    "said says told mom dad mum mother father grandma grandpa family parents doctor pharmacist nurse school teacher fruit delayed release sodium daily twice once " +
    "off remove removed update updated anymore longer new old note notes plan record records list instead remember actually ever " +
    "what which who whom whose why how when where is are was were does did can could would should will may might must any kind sort type").split(" "),
);

/** A medicine or allergen name the message gives, found only next to a medicine or allergy word. */
function nameInText(kind, t, own = new Set()) {
  const pats =
    kind === "medicine"
      ? [/\b([a-z][a-z-]{3,})\s+(?:tablets?|pills?|doses?|capsules?|\d+\s?(?:mg|mcg))\b/g, /\b(?:extra|another|more|second|double|half(?: a| an)?|skip(?:ping)?|stop(?:ping)?|give (?:him|her|them)(?: an?| some| an extra| extra| more| another)?)\s+([a-z][a-z-]{3,})\b/g]
      : [/\ballergic to (?:the |any )?([a-z][a-z-]{2,})\b/g, /\b([a-z][a-z-]{2,})\s+allerg\w*/g];
  for (const re of pats) for (const m of t.matchAll(re)) if (!GENERIC.has(m[1]) && !GENERIC.has(stem(m[1])) && !own.has(m[1])) return m[1];
  return null;
}

export function namedRecords(kind, rows, text, { names = [] } = {}) {
  const t = normalizeText(text);
  const has = (w) => new RegExp(`\\b${w}(?:s|es)?\\b`).test(t) || new RegExp(`\\b${stem(w)}(?:s|es)?\\b`).test(t);
  const named = rows.filter((r) => recordKeys(kind, r).some(has));
  if (named.length) return { named, missing: null, general: false };
  const own = new Set(names.flatMap((n) => normalizeText(n).split(/\s+/)));
  const missing = nameInText(kind, t, own);
  if (missing) return { named: [], missing, general: false };
  return { named: [], missing: null, general: true };
}
