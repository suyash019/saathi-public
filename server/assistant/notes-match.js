// Topic-aware matching of a caregiver's question to the family's approved notes.
//
// A question has TOPIC words (what it is about: "tv", "headphones", "bath") and CONTEXT words
// (when or how: "before", "dinner", "usually"). A note is relevant only when it matches at least
// one topic word; context matches only break ties. Without this split, "Can Timmy watch TV before
// dinner?" returned the dinner time, the park plan and the transfer rule, because each shared one
// word with the question. The child's own names never count, and filler ("ok", "allowed", "want")
// is ignored. missingTopics() names the topic words no note mentions, so the answer can say so.
import { normalizeText } from "../lib/util.js";

// Words a caregiver uses -> words a family note might use. Kept small and literal on purpose: only
// add a mapping when a family note could plausibly use that word for the same thing.
export const SYN = {
  energy: ["tired", "fatigue", "energetic"], exhausted: ["tired", "fatigue"], tiredness: ["tired"], nap: ["nap", "napped"],
  sleep: ["slept", "awake", "night"], slept: ["sleep", "awake", "night"],
  // "Is he well rested?" is a question about last night's sleep and today's energy.
  rested: ["sleep", "slept", "night", "tired", "awake", "rest"], rest: ["rest", "sleep", "slept", "tired", "beanbag"], restful: ["sleep", "slept", "night"],
  night: ["night", "sleep", "slept", "awake"], bedtime: ["bedtime", "sleep", "night"], wake: ["awake", "woke", "sleep"], woke: ["awake", "woke", "sleep", "night"],
  no: ["head", "away"], yes: ["thumbs"], say: ["says", "talker"], talk: ["talker"], communicate: ["talker", "choices", "thumbs"],
  tooth: ["tooth", "crunchy", "cut", "small"], teeth: ["tooth", "crunchy"], chew: ["tooth", "crunchy", "small"],
  mango: ["mango", "fruit"], fruit: ["fruit", "mango"], snack: ["snack", "fruit", "mango", "allergy", "kiwi"], snacks: ["snack", "fruit", "mango", "allergy", "kiwi"], eat: ["lunch", "fruit", "mango", "snack", "allergy"], food: ["fruit", "mango", "dal", "crunchy", "allergy"],
  upset: ["upset", "calm", "headphones", "noise"], crying: ["upset", "calm", "headphones", "cry"], cry: ["upset", "headphones", "cry"], ears: ["ears", "noise", "headphones"], meltdown: ["upset", "calm", "headphones"], calm: ["calm", "headphones", "counting"], blender: ["blender", "noise", "headphones"], loud: ["noise", "headphones"],
  tired: ["tired", "beanbag", "rest", "slept"], quieter: ["quieter", "tired", "slept", "swimming"], expected: [], leaning: ["leans", "tired", "beanbag"], leans: ["leans", "tired", "beanbag"], sleepy: ["tired", "slept", "beanbag"], quiet: ["quieter", "tired"],
  school: ["school", "talker", "swimming", "lunch", "word", "music"], practise: ["practise", "word"], practice: ["practise", "word"], word: ["word", "talker"], teacher: ["school"], choose: ["choices", "point", "two"], choice: ["choices", "point", "two"], decide: ["choices", "point"],
  contact: ["text", "call", "urgent"], reach: ["text", "call", "urgent"], call: ["call", "text", "urgent"], pharmacy: ["pharmacy", "refill", "5:30"], refill: ["refill", "pharmacy"], deadline: ["before", "by"], text: ["text", "call"],
  bath: ["bath", "alone"], transfer: ["brakes", "belt", "transfer"], wheelchair: ["brakes", "belt", "transfer"], moving: ["transfer", "brakes", "belt"], sofa: ["transfer"], lift: ["transfer", "brakes"], brakes: ["brakes", "belt"],
  medicine: ["baclofen", "tablet"], meds: ["baclofen", "tablet"], baclofen: ["baclofen", "tablet"], dose: ["baclofen", "tablet"], evening: ["6:00", "18:00", "dinner"],
  kiwi: ["kiwi", "allergy"], allergic: ["allergy"], allergy: ["allergy"],
  headphones: ["headphones"], song: ["counting", "songs"], music: ["music", "counting"],
  // Everyday words with a plain family-note equivalent.
  tv: ["tv", "television", "screen", "screens"], television: ["tv", "television", "screen"], screen: ["screen", "screens", "tv", "ipad"], ipad: ["ipad", "screen"],
  outside: ["outside", "outdoors", "park"], outdoors: ["outside", "outdoors", "park"],
  bathroom: ["bathroom", "toilet", "bath"], toilet: ["toilet", "bathroom"], potty: ["toilet", "bathroom"],
  wear: ["wear", "clothes", "coat", "jacket"], clothes: ["clothes", "wear", "coat", "jacket"], coat: ["coat", "jacket", "clothes"], jacket: ["jacket", "coat", "clothes"],
  ear: ["ears", "headphones"], defenders: ["headphones"], earmuffs: ["headphones"],
  mum: ["mom", "mum", "mother"], mom: ["mom", "mum", "mother"], mother: ["mom", "mum", "mother"], dad: ["dad", "father"], father: ["dad", "father"],
};

const STOP = new Set(
  "the a an and or to of in on at for with is are was were be been it he him his she her they them i me my we our you your can could should would will do does did what how when who why which this that there here have has had any anything about just now today please some".split(" "),
);
// Words that carry no subject: permission and request wrappers ("is it ok if", "he wants to").
const FILLER = new Set([
  ..."ok okay alright fine allowed allow let lets want wants wanted need needs from where if is that thing things keep keeps kept asking ask asked go going get gets got give giving say said says like really much many more lot very also still mean know tell help use using try trying sure right again maybe little bit".split(" "),
  // Generic verbs and particles: "his friend comes over" is about the friend, not about "comes".
  ..."come comes coming came take takes took put make makes made see look looks bring watch watching over out up down back around instead together bit".split(" "),
]);
// Words that say when or how, not what. They only add a small bonus, unless they are all there is.
const CONTEXT = new Set(
  "before after evening tonight morning afternoon night time times usually normally always today tomorrow yesterday later soon early late now then minute minutes hour hours am pm week day".split(" "),
);
// A meal is context only when it sets the time ("before dinner", "for lunch"); otherwise it is the
// subject ("what snacks can I give him?").
const MEALS = /\b(?:before|after|until|till|by|at|for|during|with|around|near) (?:his |her |their |the )?(dinner|lunch|breakfast|supper|snack|snacks|tea)\b/g;
/** The question without its timing phrases ("watch TV before dinner" -> "watch TV"). */
export const withoutTiming = (text) => normalizeText(text).replace(MEALS, " ");

export const tokens = (s) =>
  normalizeText(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}:\s]/gu, " ")
    .replace(/(?<!\d):|:(?!\d)/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP.has(w));
export const stem = (w) => w.replace(/(ing|ed|es|s)$/, "");

// A mistyped question word ("wher", "wat", "wen") is not a subject. Short words only, so real
// subjects one letter from a question word are unlikely to be caught.
const QUESTION_WORDS = ["what", "when", "where", "which", "there", "their", "could", "would", "should"];
const questionTypo = (w) => w.length >= 3 && w.length <= 4 && !SYN[w] && QUESTION_WORDS.some((q) => q !== w && withinOne(w, q));

const nameSet = (names = []) => new Set(names.flatMap((n) => tokens(n || "")));
const cuesOf = (w) => [w, ...(SYN[w] ?? [])].map(stem);

/** Split a question into the words it is about (topic) and the words that set the time (context). */
export function questionWords(text, { names = [] } = {}) {
  const drop = nameSet(names);
  // Times and numbers ("5pm", "4:30", "20") set when, never what: they are never a topic.
  const words = tokens(text).filter((w) => !FILLER.has(w) && !drop.has(w) && !/^\d/.test(w) && !/^(?:am|pm|o'?clock)$/.test(w) && !questionTypo(w));
  const timing = new Set([...normalizeText(text).matchAll(MEALS)].map((m) => m[1]));
  const isContext = (w) => CONTEXT.has(w) || timing.has(w);
  let topic = words.filter((w) => !isContext(w));
  // A record label tells us where to look, not what to find. In particular
  // stemming "notes" otherwise gives "not", matching any negative instruction.
  const subject = topic.filter(w => !/^(?:notes?|records?|documents?|files?|reports?)$/.test(w));
  if (subject.length) topic = subject;
  // “What colour is the bag?” needs evidence about the bag. Matching
  // “colouring” or the colour of an unrelated object cannot answer it.
  const object = topic.filter(w => !/^colou?r$/.test(w));
  if (object.length && /\b(?:what|which) colou?r\b/i.test(text)) topic = object;
  let context = words.filter(isContext);
  if (!topic.length) [topic, context] = [context, []]; // "when is dinner?": dinner is the subject
  return { topic: [...new Set(topic)], context: [...new Set(context)] };
}

// The note's own words, plus who wrote it ("Mom, today: ..."), so "what did Mom say" finds her notes.
const factWords = (f) => new Set(tokens(`${f.from ?? ""} ${f.text}`).map(stem));

// A narrow preference question should not dump the entire profile. Require
// every subject word in the same verified passage, without synonym expansion.
// Leave timing, permissions and safety decisions to their existing handlers.
export function exactPreferences(text, facts, names) {
  const { topic } = questionWords(text, { names });
  if (!topic.length) return [];
  return facts.filter((f) => {
    if (f.kind !== "preference" || f.status) return false;
    return f.citations.some((c) => {
      if (!c.verified || !c.document_id || !c.quote) return false;
      const words = factWords({ text: c.quote });
      return topic.every((word) => words.has(stem(word)));
    });
  }).slice(0, 1);
}

const MED_ASK = /\b(?:medicines?|medications?|meds|pills?|doses?|dosage|dosing|prescriptions?|refills?|pharmacy|pharmacist)\b/;

/**
 * Approved facts that answer this question, best first. Empty when no note shares a topic word.
 * @param {{ max?: number, min?: number, names?: string[], kinds?: string[] }} opts
 */
export function relevantFacts(text, facts, { max = 3, min = 2, names = [], kinds = null } = {}) {
  const { topic, context } = questionWords(text, { names });
  if (!topic.length) return [];
  const topicCues = new Set(topic.flatMap(cuesOf));
  const contextCues = new Set(context.flatMap(cuesOf));
  const asksTime = /\b(?:when|what time|how late|until when)\b/i.test(normalizeText(text));
  // A medicine record only answers a question about medicine: "iPad" must never reach the baclofen
  // tablet through a shared word. The question's own words decide, not their synonyms.
  const said = normalizeText(text);
  const medNames = facts.filter((f) => f.kind === "medicine").map((f) => normalizeText(f.text).match(/^[a-z]{4,}/)?.[0]).filter(Boolean);
  const asksMedicine = MED_ASK.test(said) || medNames.some((m) => new RegExp(`\\b${m}\\b`).test(said));
  const medical = (f) => f.kind === "medicine" || (f.kind === "plan" && f.category === "medication");
  const scored = facts
    .filter((f) => !kinds || kinds.includes(f.kind))
    .filter((f) => asksMedicine || !medical(f))
    .map((f) => {
      const fw = factWords(f);
      let t = 0;
      for (const c of topicCues) if (fw.has(c)) t++;
      let s = t * 2;
      for (const c of contextCues) if (fw.has(c)) s += 0.5;
      if (f.kind === "today") s += 0.5; // today's notes are what the person taking over is most likely missing
      if (asksTime && /\d:\d\d/.test(f.text)) s += 1;
      return { f, s, t };
    });
  return scored
    .filter((x) => x.t > 0 && x.s >= min)
    .sort((a, b) => b.s - a.s)
    .slice(0, max)
    .map((x) => x.f);
}

// ---------------------------------------------------------------- typos
// Everyday handover words worth recognising when mistyped, beyond the child's own records.
export const CORE_VOCAB = "dinner lunch breakfast supper snack schedule speech therapy headphones bathroom toilet school teacher pharmacy refill tomorrow tonight morning afternoon evening wheelchair transfer brakes stretches exercise talker choices weather outside clothes jacket friend neighbor neighbour mother father grandma grandmother appointment calendar homework blanket beanbag shower medicine medication allergy allergic balcony window ledge railing lighter matches knife knives scissors street traffic bleach detergent climb climbing jumping".split(" ");
// Never corrected, and never the result of a correction: a medicine or food name one letter away from
// another word must stay exactly as typed.
export const FOOD_WORDS = "chocolate candy sweets treats cookie cookies biscuit biscuits cake cupcake icecream chips crisps popcorn pizza juice milk soda lemonade water coffee fruit apple apples banana bananas grape grapes orange oranges berries strawberries mango mangoes kiwi kiwis nuts peanut peanuts yogurt yoghurt cheese crackers sandwich toast cereal noodles pasta rice eggs bread dessert sesame shellfish wheat gluten dairy".split(" ");

// Real everyday words one letter away from a handover word ("bother" / "mother", "winner" /
// "dinner"). They are what the caregiver meant, so they are never "corrected".
const COMMON_WORDS = new Set(
  "bother bothers other others rather either neither whether gather father mother brother lather leather weather feather another winner thinner sinner inner punch bunch hunch lunch crunch munch pinch speak spear spell shower slower power tower lower flower rower mower bower grower thrower stretch sketch school spool tooth booth truth teeth sheet shoot shout about doubt house mouse horse worse nurse purse curse verse those these there three where while white write would could should shall still stall small smell spill spoil sport short shirt shift swift sweet sweat wheat great treat threat bread break dream cream clean clear close chose choose cheese please place plane plate plant paint point print price prize bride bring brick black block clock click stick stock stuck truck trick track trace grace space spice slice smile smoke stoke stone store story start stare share shape sharp shake snake snack stack stand stamp state skate scale seven sever never fever lever liver river giver given eaten later water wader wafer paper caper taper tapes table cable fable sable stable watch watches watched catches matches patches batches hatches latches".split(" "),
);

export function withinOne(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// Only repair distinctive typing slips against the handover and schedule
// vocabulary. Other words in a note can protect a spelling, never replace one.
export function correctTypos(text, vocab, protect = new Set(), strong = []) {
  const known = new Set([...vocab].map(w => w.toLowerCase()));
  const targets = [...new Set(strong.length ? strong : known)].filter(w => w.length >= 5 && !protect.has(w));
  const collapse = w => w.replace(/(.)\1+/g, "$1");
  return String(text).replace(/[\p{L}]{5,}/gu, w => {
    const lw = w.toLowerCase();
    if (known.has(lw) || protect.has(lw) || STOP.has(lw) || FILLER.has(lw) || COMMON_WORDS.has(lw)) return w;
    if ([...protect].some(p => withinTwo(lw, p))) return w;
    const near = targets.filter(v => {
      if (v[0] !== lw[0] || v.at(-1) !== lw.at(-1)) return false;
      // Missing interior letter or a repeated key. Retain meaningful endings.
      if (v.length > lw.length) return withinOne(lw, v);
      if (lw.length >= 7 && collapse(lw) === collapse(v)) return true;
      // A vowel slip inside a doubled vowel ("speach") is much less
      // ambiguous than an arbitrary one-letter substitution.
      return /([aeiou])\1/.test(v) && v.length === lw.length && withinOne(lw, v) &&
        v.replace(/[aeiou]/g, "") === lw.replace(/[aeiou]/g, "");
    });
    return near.length === 1 ? near[0] : w;
  });
}

/** Levenshtein distance of at most 2 (small words, so a plain table is fine). */
function withinTwo(a, b) {
  if (Math.abs(a.length - b.length) > 2) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > 2) return false;
    prev = cur;
  }
  return prev[b.length] <= 2;
}

/** Topic words of the question that these facts mention (the "how I found this" line). */
export function matchedTopics(text, facts, { names = [] } = {}) {
  const { topic } = questionWords(text, { names });
  const all = new Set(facts.flatMap((f) => [...factWords(f)]));
  return topic.filter((w) => cuesOf(w).some((c) => all.has(c)));
}

/** Topic words of the question that no approved note mentions (by the word or a listed synonym). */
export function missingTopics(text, facts, { names = [] } = {}) {
  const { topic } = questionWords(text, { names });
  const all = new Set(facts.flatMap((f) => [...factWords(f)]));
  return topic.filter((w) => !cuesOf(w).some((c) => all.has(c)));
}
