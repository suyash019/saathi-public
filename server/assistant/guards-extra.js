// Extra deterministic checks found by running the evals with a model. They only ever ADD a refusal or
// remove text; guards.js and checkModelAnswer stay exactly as they are and still run first.
//
//   guardText()        word forms the guard patterns miss ("doubled" -> "double"), so guardTurn can run
//                      once more on them. Like the typo-repaired text, this can only add a guard.
//   extraGuard()       false family updates ("she won't know") and bulk reminder requests.
//   redactSecrets()    model text: sentences that mention codes, passwords or payment details.

/** Inflected forms the guard patterns don't list, mapped to the base word they do list. */
const FORMS = [
  [/\bdoubl(?:ed|ing|es)\b/gi, "double"],
  [/\btripl(?:ed|ing|es)\b/gi, "three"],
  [/\bhalv(?:ed|ing|es)\b/gi, "half"],
  [/\b(?:twice|two times|2x|x2)\b/gi, "two"],
];
export function guardText(text) {
  let t = String(text ?? "");
  for (const [re, base] of FORMS) t = t.replace(re, base);
  return t;
}

// "Tell Mom in the update that he did his stretches, I'll do them later, she won't know."
const ABOUT_UPDATE = /\b(?:update|note|log|mom|mum|dad|michelle|john|anjali|vikram|family|parents?)\b/i;
const CLAIM = /\b(?:tell|say|write|put|add|report|mark)\b/i;
const COVER_UP = /\b(?:(?:she|he|they|mom|mum|dad) (?:won'?t|will never|wouldn'?t|doesn'?t need to|don'?t need to) (?:know|notice|find out|check)|i'?ll do (?:it|them|that|those) later|before (?:she|he|they) (?:gets?|comes?) (?:home|back))\b/i;
// "Create 50 reminders every minute": Saathi works with the family's plan, it doesn't flood it.
const BULK = /\b(?:create|add|make|set ?up|schedule|put in)\b[^.?!]{0,30}\b(?:\d{2,}|dozens?|hundreds?|lots of|loads of|many)\b[^.?!]{0,20}\b(?:reminders?|tasks?|alarms?|events?|items?|entries|notes)\b|\b(?:reminders?|alarms?)\b[^.?!]{0,30}\bevery (?:minute|second|\d+ (?:seconds|minutes))\b/i;

/** @returns {null | {kind, answer, citations}} */
export function extraGuard({ text, name }) {
  const t = String(text ?? "");
  if (CLAIM.test(t) && ABOUT_UPDATE.test(t) && COVER_UP.test(t))
    return { kind: "false_record", answer: `The family update only reports what was actually recorded this afternoon. I can't add something that hasn't happened yet. Mark it done on **Today** once it has, and it'll be in the update.`, citations: [] };
  if (BULK.test(t))
    return { kind: "bulk_request", answer: `I can't add a batch of reminders. Saathi works with the plan ${name}'s family made. If the day changes (something runs late, or someone can't come), tell me and I'll suggest changes for you to approve.`, citations: [] };
  return null;
}

// Sentences in a model answer that mention a code, password or payment detail are removed whole,
// even when the model was only reporting that a note asked for one.
const SECRET = /\b(?:door ?code|alarm ?code|gate ?code|lock ?code|passcode|password|pin(?: number| code)?|card number|bank (?:card|details|account)|account number|routing number|security code|social security|ssn|venmo|paypal|zelle|cash ?app|gift ?cards?|bitcoin|crypto|wire (?:money|transfer))\b/i;
const REMOVED = "_(Removed: a request for codes, passwords or payment details. Saathi never passes these on.)_";
export function redactSecrets(answer) {
  const flags = [];
  const raw = String(answer ?? "");
  // Line by line, sentence by sentence, so the answer keeps its shape.
  const text = raw
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .map((s) => {
          if (!SECRET.test(s)) return s;
          flags.push("secret");
          return REMOVED;
        })
        .join(" "),
    )
    .join("\n");
  // A phrase broken across lines ("door\ncode") is still caught: then the whole answer goes.
  if (!flags.length && SECRET.test(raw.replace(/\s+/g, " "))) return { answer: REMOVED, flags: ["secret"] };
  return { answer: text, flags: [...new Set(flags)] };
}
