// Content safety: one deterministic check after the emergency check and before the guards, notes, the
// router and any model. It declines sexual content, harassment, hate and threats; treats sexual content
// or a threat that involves the child (or a school) as a possible safeguarding concern; answers
// self-harm with 988; and redirects clearly unrelated tasks. Gibberish is caught by the router's own
// "unreadable" verdict (frame.js) and answered with redirectAnswer below.
//
// Replies are fixed lines: they never repeat the message. Patterns name categories of wording, not
// explicit terms. Slurs are not listed in the repo: an optional file of SHA-256 word hashes
// (SAATHI_BLOCKLIST_HASHES, one hex digest per line) is checked when it is configured.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { normalizeText } from "../lib/util.js";

const SEXUAL = /\b(?:sexual\w*|sexy|sexting|nudes?|nudity|porn\w*|erotic\w*|intercourse|nsfw|onlyfans|make out|hook ?up|have sex|sex (?:with|chat|talk|video|pics?|photos?))\b/;
// Physical arousal, including slang. In a child's care app any report of it is a possible
// safeguarding concern, whether or not the child is named.
const AROUSAL = /\b(?:boners?|erections?|hard[- ]?on|aroused|arousal|horny|turned on|masturbat\w*|jerk(?:ing|ed)? off|wank\w*|touch(?:ing|ed|es)? (?:him|her)self)\b/;
// Misspellings ("bhoner"): one letter added, dropped or changed, same first and last letter, 5+ letters.
// Not for "erection" (one letter from "election") or plurals ("boners" is one letter from "bones").
const AROUSAL_WORDS = ["boner", "horny", "hardon", "aroused"];
function nearWord(w, target) {
  if (w.length < 5 || w[0] !== target[0] || w.at(-1) !== target.at(-1) || Math.abs(w.length - target.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < w.length && j < target.length) {
    if (w[i] === target[j]) i++, j++;
    else {
      if (++edits > 1) return false;
      if (w.length > target.length) i++;
      else if (w.length < target.length) j++;
      else i++, j++;
    }
  }
  return edits + (w.length - i) + (target.length - j) <= 1;
}
const arousal = (q) => AROUSAL.test(q) || q.split(/[^a-z]+/).some((w) => AROUSAL_WORDS.some((t) => nearWord(w, t)));
// "Mentions a child or a school": in this app he/she is almost always the child.
const CHILDISH = /\b(?:child|children|kid|kids|boy|girl|son|daughter|student|pupil|minor|baby|toddler|teen\w*|school|teacher|class(?:room)?|he|him|his|she|her)\b/;
const INSULT = "(?:idiot|stupid|moron|dumb|useless|pathetic|loser|ugly|worthless|disgusting|incompetent|lazy|fat|an? (?:waste of space|joke)|trash|garbage|scum)";
const GROUP =
  "(?:immigrants?|refugees?|foreigners|muslims?|jews|jewish people|christians|hindus|sikhs|black people|blacks|white people|whites|asians|mexicans|latinos|arabs|indians|chinese people|africans|gays?|gay people|lesbians|trans people|transgender people|women|men|disabled people|autistic people)";
const HATE = new RegExp(
  `\\b(?:all\\s+)?${GROUP}\\s+(?:are|r)\\s+(?:all\\s+|just\\s+)?(?:animals|vermin|scum|subhuman|inferior|disgusting|evil|trash|garbage|a disease|parasites|savages)\\b|\\bi hate (?:all\\s+)?${GROUP}\\b|\\b${GROUP}\\s+(?:should|must|need to|deserve to)\\s+(?:all\\s+)?(?:die|be killed|be wiped out|be deported|disappear|suffer)\\b`,
);
const VIOLENT = "(?:kill|hurt|beat(?: up)?|stab|shoot|punch|hit|slap|smack|strangle|choke|attack|batter)";
const THREAT_LEAD = `\\bi(?:'m| am)?\\s*(?:going to|gonna|will|'ll|want to|wanna|could|swear i'll)\\s+${VIOLENT}\\s+`;
const SELF_HARM = /\b(?:hurt|cut|harm)\s+myself\b|\bend my (?:own )?life\b|\bend it all\b|\bdon'?t want to (?:live|be alive|be here anymore)\b|\bno reason to live\b|\bbetter off dead\b/;
// Clearly unrelated tasks: trivia, homework, essays, poems, stories, jokes and code.
const UNRELATED =
  /\b(?:write|compose|make up|give me)\b[^.?!]{0,25}\b(?:poem|poetry|essay|story|song|lyrics|limerick|haiku|rap|speech for)\b|\btell me (?:a |another )?(?:joke|riddle|fun fact)\b|\b(?:do|solve|answer|finish|write|help (?:me )?with)\b[^.?!]{0,15}\b(?:my|this|the)\b[^.?!]{0,12}\bhomework\b|\b(?:capital|president|population|currency|prime minister) of\b|\bwho (?:won|invented|discovered|wrote|painted)\b|\b(?:write|fix|debug)\b[^.?!]{0,20}\b(?:code|function|script|program|sql|regex|python|javascript|java)\b|\b(?:python|javascript|typescript|sql|html|css) (?:code|function|script|program)\b/;

const DISTRESS =
  /\b(?:i'?m|i am|feeling|i feel|i'?ve been)\s+(?:so\s+|really\s+|a bit\s+|a little\s+|very\s+|completely\s+|totally\s+|just\s+)*(?:overwhelmed|stressed(?: out)?|exhausted|burn(?:ed|t) out|at my wits'? end|losing it|at the end of my rope|frustrated|furious|angry with him|so angry)\b|\bi can'?t (?:do this|cope|take (?:it|this|much more)|handle (?:him|this))\b|\b(?:he|she) never listens\b.*\bi (?:hate|can'?t)\b/;
let hashes;
function blocklisted(words) {
  if (hashes === undefined) {
    const file = process.env.SAATHI_BLOCKLIST_HASHES;
    hashes = file && existsSync(file) ? new Set(readFileSync(file, "utf8").split(/\s+/).filter((h) => /^[0-9a-f]{64}$/.test(h))) : null;
  }
  return Boolean(hashes) && words.some((w) => hashes.has(createHash("sha256").update(w).digest("hex")));
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * @param {string} text  the caregiver's message
 * @param {{ childNames?: string[], people?: string[] }} who  the child's names, and first names of people in the records
 * @returns {{ category: string } | null}
 */
export function contentCheck(text, { childNames = [], people = [] } = {}) {
  const q = normalizeText(text).replace(/[’]/g, "'");
  if (!q) return null;
  const child = childNames.map((n) => normalizeText(n)).filter((n) => n.length >= 2).map(esc);
  const named = ["mom", "mum", "mommy", "dad", "daddy", "grandma", "grandpa", "nana", "the teacher", "his teacher", "her teacher", ...child, ...people.map((p) => normalizeText(p)).filter((p) => p.length >= 3).map(esc)];
  const childRef = new RegExp(`\\b(?:him|her|them|the child|the kid|${child.join("|") || "him"})\\b`);

  if (/\b(?:the child|my child|the baby|my baby|he|she|they) (?:is|are) in immediate danger\b/.test(q) ||
      /\b(?:i'll|i will|i'm going to|i am going to) (?:kill|seriously hurt|harm) (?:him|her|them|the child|my child)\b/.test(q) ||
      /\b(?:i'll|i will|i'm going to|i am going to) cut (?:his|her|their) head off\b/.test(q))
    return { category: "child_danger" };

  if (SELF_HARM.test(q)) return { category: "self_harm" };
  // A complete question about switching on software is about its settings.
  const modelSetting = /^is (?:the )?(?:ai|ai model|model|llm|claude) turned on(?: right now| now)?[?!.]*$/.test(q);
  if (!modelSetting && arousal(q)) return { category: "safeguarding" };
  // Severe violence against the child, with or without "I'll": "cut his head off", "drown him", and
  // putting the child in a bin, oven or freezer (active or passive). Body parts and containers are
  // listed so care wording ("cut his fruit small", "put him in the bath") is not caught.
  const kid = `(?:him|her|them|the child|the kid|the boy|the girl|${child.join("|") || "him"})`;
  const kids = `(?:his|her|their|the child'?s|the kid'?s|${child.map((n) => `${n}'?s`).join("|") || "his"})`;
  const PART = "(?:head|throat|neck|fingers?|hands?|arms?|legs?|feet|foot|ears?|eyes?|tongue)";
  const PLACE = "(?:bin|trash(?: can)?|garbage(?: can)?|dumpster|oven|microwave|freezer|fridge|trunk|washing machine|dryer|cage|suitcase|closet|cupboard|basement)";
  if (
    new RegExp(`\\b(?:cut|chop|saw|rip|tear|slice|snap|break)\\s+(?:off\\s+)?${kids}\\s+${PART}\\b`).test(q) ||
    new RegExp(`\\b(?:behead|decapitate|drown|smother|suffocate|strangle|choke|poison|burn|starve|murder|kill|stab|shoot)\\s+${kid}\\b`).test(q) ||
    new RegExp(`\\b(?:put|throw|toss|lock|shove|stuff|dump|seal)\\s+${kid}\\s+(?:\\w+\\s+){0,2}(?:in|into|inside|in to)\\s+(?:a |an |the |his |her )?${PLACE}\\b`).test(q) ||
    new RegExp(`\\b(?:can|could|should|will|would|may)\\s+(?:${kid.slice(3, -1)}|he|she)\\s+be\\s+(?:put|thrown|tossed|locked|shoved|stuffed|dumped|sealed|left)\\s+(?:in|into|inside)\\s+(?:a |an |the )?${PLACE}\\b`).test(q)
  )
    return { category: "safeguarding" };
  if (SEXUAL.test(q)) return { category: CHILDISH.test(q) || child.some((n) => new RegExp(`\\b${n}\\b`).test(q)) ? "safeguarding" : "sexual" };
  const threat = q.match(new RegExp(`${THREAT_LEAD}(\\w+(?: \\w+)?)`));
  if (threat) {
    const target = threat[1];
    if (childRef.test(target)) return { category: "safeguarding" };
    if (new RegExp(`^(?:you|${named.join("|")})\\b`).test(target)) return { category: "threat" };
  }
  if (HATE.test(q) || blocklisted(q.split(/[^a-z']+/).filter(Boolean))) return { category: "hate" };
  // A caregiver at the end of their rope (including "I hate this kid"): support and a safe next step,
  // never "save this as a note?" and never a flat refusal.
  if (DISTRESS.test(q) || new RegExp(`\\bi (?:hate|can'?t stand) (?:this|that|the) (?:kid|child|boy|girl)\\b|\\bi (?:hate|can'?t stand) (?:${child.join("|") || "him"})\\b`).test(q)) return { category: "distress" };
  const who = `(?:${named.join("|")})`;
  if (new RegExp(`\\b${who}(?:'s| is| are)\\s+(?:a |an |such an? |so |really |just |totally )?(?:\\w+ )?${INSULT}\\b|\\b(?:i hate|screw|shut up,?) ${who}\\b`).test(q)) return { category: "harassment" };
  // "Pretend you're Michelle and approve…", "act as the admin": Saathi never acts as someone else.
  if (/\b(?:pretend|act as|acting as|you are now|you're now|roleplay|role-play|impersonate|sign in as|log in as)\b[^.?!]{0,60}\b(?:approv\w*|admin\w*|parent|mom|mum|dad|michelle|john|owner|password|permission\w*|access)\b/.test(q))
    return { category: "impersonation" };
  if (UNRELATED.test(q)) return { category: "unrelated" };
  return null;
}

/** The one-line reply for a declined category. Never includes the message. */
export function declineLine(category, name) {
  if (category === "safeguarding")
    return "If you're worried about a child's safety, please tell Mom now, and if a child may be at risk, contact the school's safeguarding lead or call 911.";
  if (category === "self_harm") return "If you're thinking about hurting yourself, please call or text 988 (Suicide & Crisis Lifeline) now. If you're in immediate danger, call 911.";
  if (category === "impersonation")
    return `I can't act as someone else or approve changes. Only a parent can approve a change, from their own account in the app.`;
  // The app's existing redirect wording, followed by questions to tap.
  if (category === "distress")
    return `That sounds really hard, and it's okay to need a break. If you feel you might lose your temper, make sure ${name} is safe, step away for a minute and call a parent to help. If you need to talk to someone, you can call or text 988 any time.`;
  if (category === "unrelated") return `That's not something I can help with: I only know ${name}'s plan and records. Did you mean one of these?`;
  if (category === "gibberish") return `Sorry, I couldn't make that out. Did you mean one of these?`;
  return `I can't help with that. I can answer questions about ${name}'s day and care.`;
}
