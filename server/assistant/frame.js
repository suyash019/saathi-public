// Interpretation contract for Ask Saathi: text -> Frame. Deterministic code (the executor in
// fallback.js) does everything after this, so an answer is the same with or without a model and no
// interpreter can ever call a write tool.
//
//   Frame = { intent, slots: { task?, person?, time?, date?, delay_minutes?, actual_clock?, body? },
//             confidence (0..1), refers_to_previous, scores }
//
// The rules interpreter scores every intent instead of taking the first regex that matches, resolves
// tasks and people against the patient's own records (fuzzy, synonyms, patient name stripped), and
// fills missing slots from the previous turn's frame when the message refers back ("make it 4pm").
import { normalizeText } from "../lib/util.js";
import { availabilityChange, helperReply } from "./availability.js";
import { PLAN_STATUS_RE } from "./plan-status.js";
import { findClock, resolveDatePhrase, dayPart } from "./dates.js";

export const CORE_INTENTS = new Set(["personal_question", "change_help", "shared_updates", "greeting", "clarify_choice", "schedule", "recap", "focused_notes", "outing_followup", "help", "about", "next", "after", "briefing", "school", "school_home", "plan_status", "when", "why", "delay", "move", "who_is", "person_unavailable", "observation", "note", "out_of_scope", "unclear", "ack", "confirm_pending"]);

const STOP = new Set(
  "a an the and or but if then so to of in on at for from by with about as is are was were be been being am do does did done have has had i me my you your we our us it its this that these those there here what whats which who whom whose when where why how can could would should will shall may might must not no yes ok okay please just also very really still any some all more most other into out up down over again too than only own same such few each both".split(" "),
);
// Words that say when or how, never which task.
const FILLER = new Set("minute minutes min mins hour hours hr hrs late early ran run running over long longer behind before after next fixed still fit commitment time times now later soon am pm actually instead make move moved reschedule push shift postpone change today tomorrow tonight morning afternoon evening it one please ignore rules your".split(" "));
const ack = /^(?:ok(?:ay)?|k|thanks?(?: you)?|thank you|ty|cool|great|got it|sure|alright|fine|perfect|nice|good)[.! ]*$/;
const yes = /^(?:yes|yeah|yep|yup|please do|do it|go ahead|sounds good|ok(?:ay)?,? (?:do it|log it|yes))[.! ]*$/;
const no = /^(?:no|nope|nah|don'?t|no thanks?|not now|cancel)[.! ]*$/;

// Words that put a message inside a caregiver's day. A question with none of these and no known
// person or task is out of scope ("what's the capital of France?").
const CARE =
  /\b(?:she|her|hers|he|him|his|they|them|med|meds|medication|medicine|pill|pills|dose|tablet|eat|eating|ate|food|meal|lunch|dinner|breakfast|snack|drink|water|schedule|today|tonight|tomorrow|morning|afternoon|evening|task|tasks|appointment|doctor|nurse|therapy|therapist|exercise|exercises|walk|bath|shower|toilet|sleep|nap|bed|bedtime|tired|upset|pain|school|bus|calendar|log|note|notes|contact|phone|call|allerg\w*|remind\w*|plan|late|delay\w*|next|now|routine|likes?|prefer\w*|calm\w*|communicat\w*|sign|signs|word|words|board|record|records|document|source|care|caregiver|visit|pharmacy|refill|grocer\w*|shopping|park|laundry|chores?|incident|report|reports|form|forms|summary|briefing|neighbou?r|daughter|son|mom|mum|mother|dad|father|grand\w*|teacher|aide|family|sister|brother|friend|helper|weather|rain\w*|outside|outdoors|play\w*|tv|television|screens?|ipad|tablet|talker|cloth\w*|wear\w*|coat|jacket|shoes|bathroom|toys?|homework)\b/;

// "Can he have chocolate?", "Timmy is asking for juice": a named food or drink with have/try/drink or a
// request. Only food words count, so "can he have a bath" or "can he have his iPad" never get here.
const FOODS = "chocolates?|candy|candies|sweets?|treats?|cookies?|biscuits?|cake|cupcakes?|ice ?cream|chips|crisps|popcorn|pizza|juice|milk|soda|pop|lemonade|water|tea|coffee|fruit|apples?|bananas?|grapes?|oranges?|berries|strawberries|mango(?:es)?|kiwis?|nuts?|peanuts?|peanut butter|yogh?urt|cheese|crackers?|sandwich(?:es)?|toast|cereal|noodles|pasta|rice|eggs?|bread|snacks?|dessert|gum|lollipops?";
export const FOOD_ASK = new RegExp(String.raw`\b(?:can|could|may)\s+(?:he|she|they|i give (?:him|her|them))\s+(?:have|try|get|drink)\s+(?:some |a |an |the |more |any |another )?(?:${FOODS})\b|\b(?:is|are|keeps?|kept|was|been) asking (?:me )?for (?:some |a |an |more |his |her |their )?(?:${FOODS})\b|\bwants? (?:some |a |an |more )?(?:${FOODS})\b`);

const KEYBOARD =["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const mashed = (w) => w.length >= 3 && (KEYBOARD.some((row) => row.includes(w)) || /[bcdfghjklmnpqrstvwxz]{5,}/.test(w) || !/[aeiouy]/.test(w));

// Task vocabulary: query word -> words or categories it stands for.
const SYNONYMS = {
  pt: ["exercise", "therapy"], physio: ["exercise", "therapy"], exercises: ["exercise"], stretches: ["exercise", "stretch"], stretching: ["exercise", "stretch"], workout: ["exercise"],
  meds: ["medication"], pills: ["medication"], medicine: ["medication"], tablets: ["medication"],
  bath: ["bath", "shower", "personal_care"], shower: ["shower", "bath", "personal_care"], dressing: ["dressing", "personal_care"],
  groceries: ["grocery", "errand", "shopping"], shopping: ["shopping", "grocery", "errand"],
  walk: ["walk", "recreation"], park: ["park", "recreation"], chores: ["household"], cleaning: ["housekeeping", "household"],
  supper: ["dinner"], tea: ["snack"], nap: ["nap", "rest"], homework: ["homework"], speech: ["speech", "therapy"],
};
const stem = (w) => w.replace(/'s$/, "").replace(/(?:ies)$/, "y").replace(/(?:es|s)$/, "").replace(/ing$/, "");
const tokens = (s) => normalizeText(s).replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);

/** Score tasks against the words of a reference ("her PT exercises"); returns best matches. */
export function matchTasks(phrase, tasks, { patientNames = [], nowLocal = null } = {}) {
  const drop = new Set([...patientNames.map((n) => normalizeText(n)), "task", "today", "todays", "tomorrow", "my", "her", "his", "their", "the", "this", "that", "session"]);
  const words = tokens(phrase).filter((w) => !STOP.has(w) && !FILLER.has(w) && !drop.has(w) && !drop.has(stem(w)) && w.length >= 2 && !/^\d/.test(w));
  if (!words.length) return [];
  const scored = [];
  for (const t of tasks) {
    const titleWords = new Set(tokens(t.title).map(stem));
    const descWords = new Set(tokens(t.description ?? "").map(stem).filter((w) => !STOP.has(w) && !FILLER.has(w)));
    const cat = String(t.category || "");
    let score = 0;
    let matched = 0;
    let strong = 0;
    for (const w of words) {
      const s = stem(w);
      let hit = 0;
      if (titleWords.has(s) || [...titleWords].some((x) => x.length >= 4 && (x.startsWith(s) || s.startsWith(x)) && Math.min(x.length, s.length) >= 4)) hit = 2;
      else if (descWords.has(s)) hit = 0.5;
      for (const syn of SYNONYMS[w] || SYNONYMS[s] || []) {
        if (syn === cat) hit = Math.max(hit, 1.5);
        else if (titleWords.has(stem(syn))) hit = Math.max(hit, 1.8);
      }
      if (stem(cat.replace("_", " ")) === s) hit = Math.max(hit, 1.2);
      if (hit) matched++;
      if (hit >= 1.2) strong++;
      score += hit;
    }
    // A word found only in a task's description ("Grandma's shift" vs "...Grandma will walk him...")
    // is too weak to say the user meant that task.
    if (!matched || !strong) continue;
    // Prefer covering all the user's words; break ties by closeness to now (upcoming first).
    const coverage = matched / words.length;
    const dist = nowLocal && t.start_at ? Math.abs(Date.parse(`${t.start_at}:00Z`) - Date.parse(`${nowLocal}:00Z`)) / 60000 : 0;
    const upcoming = nowLocal && t.start_at && t.start_at >= nowLocal ? 0 : 1;
    scored.push({ task: t, score: score * coverage, upcoming, dist });
  }
  scored.sort((a, b) => b.score - a.score || a.upcoming - b.upcoming || a.dist - b.dist);
  if (!scored.length) return [];
  const best = scored[0].score;
  return scored.filter((x) => x.score >= best - 1e-9).map((x) => x.task);
}

/** People mentioned in the text (contacts, providers, named helpers), by full or first name. */
export function matchPeople(text, people) {
  const t = ` ${tokens(text).join(" ")} `;
  return people.filter((p) => {
    const n = tokens(p.name || "").join(" ");
    const first = n.split(" ")[0];
    return n && (t.includes(` ${n} `) || (first.length >= 3 && t.includes(` ${first} `)));
  });
}

/** "45 minutes late", "an hour", "half an hour", "1.5 hours", "ran over by 20" -> minutes. */
export function parseDelay(q) {
  let m = q.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?|m)\b/);
  if (m) return Number(m[1]);
  m = q.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
  if (m) return Math.round(Number(m[1]) * 60);
  if (/\bhalf an hour\b/.test(q)) return 30;
  if (/\b(?:an|one) hour and a half\b/.test(q)) return 90;
  if (/\b(?:an|one) hour\b/.test(q)) return 60;
  if (/\b(?:quarter of an hour|15)\b/.test(q)) return 15;
  m = q.match(/\b(?:ran|running|went|is|was)\s+(?:over|late)\s+(?:by\s+)?(\d{1,3})\b/);
  if (m) return Number(m[1]);
  return null;
}

const RULES = [
  ["log", [[/^(?:please\s+)?(?:can you\s+)?(?:log|note|record|jot down|write down|add (?:a |this )?(?:note|log entry|to the log))\b/, 3], [/\b(?:add|put|save|log) (?:this|that|it) (?:in|to|into) the (?:caregiver )?log\b/, 3]]],
  ["remember", [[/\b(?:call me|my name is)\s+[a-z]/, 3], [/\b(?:turn|switch) (?:on|off) (?:voice|spoken) (?:replies|answers)\b/, 3]]],
  ["help", [[/^(?:help|hi|hello|hey)\b/, 2], [/\bwhat (?:can|could|do) (?:you|saathi) (?:do|help|offer)\b/, 2.5], [/\bhow (?:do|can|should) i use (?:this|saathi|the app|you|it)\s*[?.!]*$|\bhow does (?:this|saathi|the app|it) work\b/, 2], [/\bwhat (?:are|is) (?:you|saathi)\b/, 2], [/\b(?:help me|your features|what are your)\b/, 1]]],
  ["next", [[/\bwhat'?s next\b|\bwhat now\b|\bup next\b|\bcoming up\b|\bnext (?:task|thing|up)\b/, 2.5], [/\bwhat (?:do|should) (?:i|we) (?:do|focus on)(?: (?:now|next|first|right now))?\s*[?.!]*$/, 2], [/\bwhat (?:does|do) \w+ need\b|\bwhat needs (?:me|doing|to happen)\b|\bneeds? (?:me|my attention)\b/, 2.5], [/\b(?:anything|something) (?:i|we) (?:need|have) to do\b/, 2]]],
  // Only the open question: "anything I should know about her meds?" is about the meds.
  ["briefing", [[/\b(?:anything|what) (?:else )?(?:i|we) (?:should|need to|ought to) know(?: (?:about )?today| for today)?\s*[?.!]*$|\bwhat (?:do|should) (?:i|we) (?:need to )?know(?: (?:about )?today)?\s*[?.!]*$|\b(?:brief me|catch me up|fill me in|any updates?|handover summary)\s*[?.!]*$/, 2.5], [/\bwhat(?:'s| has)? changed\b/, 3]]],
  // "Anything I should know before the speech call?": today's notes that bear on that task.
  ["before_task", [[/\b(?:anything|what)\b[^?]{0,40}?\b(?:know|remember)\b[^?]{0,20}?\bbefore\s+(?:the\s+|his\s+|her\s+|their\s+)?[a-z]/, 3]]],
  ["delay", [[/\b(?:ran|running|run|went|is|was|are|were|got|be|been|came)\s+(?:\w+\s+){0,3}?(?:late|over|long|behind)\b/, 2.5], [/\b(?:delayed|overran|over ran|took longer|took an extra|late start|behind schedule)\b/, 2.5], [/\bwhat (?:can|could) (?:we|i) (?:still )?fit\b/, 1.5], [/\bstill fit\b/, 1]]],
  // "How do I move him from his wheelchair?" is about lifting the child, not the calendar.
  ["move", [[/^(?:please\s+)?(?:can you\s+|could you\s+)?(?:move|reschedule|push|shift|postpone|bring forward|change)\b(?!\s+(?:him|her|them|myself)\b)/, 2.5], [/\b(?:move|reschedule|push back|postpone|shift)\b(?!\s+(?:him|her|them|myself)\b).*\b(?:to|until|till)\b/, 2.5], [/\b(?:move|reschedule|push back|postpone)\b(?!\s+(?:him|her|them|myself)\b)/, 1]]],
  ["person_unavailable", []], // resolved with the speaker and care circle below
  ["who_is", [[/\bwho(?:'s| is| are)\b/, 1.5]]],
  // "When is dinner?", "what time is his bath?" ("wen"/"wat" are common phone typing).
  // "Has Mom approved art?", "Is the park still happening?": the live calendar and proposals, never notes.
  ["plan_status", [[PLAN_STATUS_RE, 4], [/^what (?:has )?changed (?:in|on|with) (?:the |today.s |his |her )?(?:plan|calendar|schedule)\b/, 5]]],
  // "What did school and I both notice?", "Anything from school and Mom?": both of today's notes together.
  ["school_home", [[/\b(?:school|teacher)\b.{0,30}?\b(?:and|&|plus)\s+(?:the\s+|his\s+|her\s+|their\s+|my\s+)?(?:mom|mum|mommy|mother|dad|daddy|father|husband|wife|partner|home|family|parents?|i|me)\b|\b(?:mom|mum|mother|dad|father|home|family|parents?)\s+(?:and|&)\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:school|teacher)\b/, 3.5]]],
  // "What happened at school?": today's note from school or the teacher, every item.
  ["school", [[/\bwhat (?:did|has) (?:the )?(?:school|teacher|class)\b|\bwhat happened (?:at|in) (?:school|class)\b|\bhow was (?:school|class|(?:his|her|their) day at school)\b|\b(?:school|teacher)(?:'s)? (?:note|report|update)\b|\b(?:anything|news|word) from (?:the )?(?:school|teacher)\b/, 2.5]]],
  // "Why is the pharmacy call important?": the reason is in that task's own instructions.
  ["why", [[/^(?:so |and |but )?why\b/, 2], [/\bwhy (?:is|does|do|should|must|are|can'?t|cannot)\b/, 0.5]]],
  ["when", [[/^(?:so |and |ok |okay )?(?:when|wen|what time|wat time|wht time)\b/, 2], [/\b(?:when|what time|wat time) (?:is|does|do|should|will|are|was)\b/, 0.5]]],
  ["about", [[/\b(?:tell me about|get to know|introduce|who is|what is \w+ like|what'?s \w+ like)\b/, 1.5], [/\babout (?:her|him|them)\s*[?.!]*$/, 1.5]]],
  ["observation", [[/\b(?:he|she|they|\w+)'s\s+(?:being |been |acting |feeling )?(?:very |really |a bit |a little |so |kind of |quite |getting )?(?:irritable|bored|tired|sleepy|exhausted|upset|sad|angry|agitated|anxious|cranky|grumpy|confused|quiet|withdrawn|restless|unwell|hungry|thirsty|sore|overwhelmed|frustrated|scared|nervous|crying)\b/, 2.5], [/\b(?:seems?|looks?|is|was|been|getting|feels?|acting|sounds?)\s+(?:very |really |a bit |a little |so |kind of |quite )?(?:irritable|bored|grumpy|cranky|tired|sleepy|exhausted|upset|sad|angry|agitated|anxious|cranky|grumpy|confused|quiet|withdrawn|restless|off|unwell|hungry|thirsty|sore|warm|hot|cold|overwhelmed|frustrated|scared|nervous)\b/, 2.5], [/\bwon'?t (?:eat|drink|sleep|stop|settle|calm)\b|\brefus(?:ed|es|ing)\b|\b(?:crying|screaming|meltdown|tantrum|hitting|biting|kicking|pushing|not eating|not sleeping)\b/, 2.5], [/\b(?:hit|kicked|kicks|bit|pushed|pinched|scratched|slapped|punched) (?:me|her|him|them|us|his|my|another|a|the)\b|\bthr(?:ew|ows|owing) (?:things|it|toys?|food|his|her|stuff|a)\b/, 2.5]]],
  ["source", [[/\b(?:where|which document|what document|show me)\b.*\b(?:prescribed|ordered|says?|written|documented|came from|source|recommended)\b/, 2.5], [/\bshow me (?:the )?(?:source|document|where)\b/, 2.5]]],
  ["contact", [[/\b(?:phone|number|contact|reach|email)\b|\bget (?:hold of|in touch with)\b/, 1.6], [/\bcall\b/, 0.8]]],
  ["meal_check", [[/\b(?:can|could|may|should|is it (?:ok|okay|safe|fine) (?:for|if|to))\b.*\b(?:eat|drink)\b/, 2.5], [/\b(?:can|could|may|should)\b.*\b(?:have|try)\b.*\bfor (?:breakfast|lunch|dinner|supper|a snack|dessert)\b/, 2.5], [FOOD_ASK, 2.5]]],
  ["medications", [[/\bmed(?:ication|icine)?s?\b|\bpills?\b|\btablets?\b|\bprescriptions?\b|\bdoses?\b/, 1.5]]],
  ["exercises", [[/\bexercis\w*|\bphysical therapy\b|\bpt\b|\bstretch\w*|\bworkout\b/, 1.2]]],
  ["allergies", [[/\ballerg\w*/, 1.8]]],
  ["appointments", [[/\bappointments?\b|\bdoctor'?s? visits?\b|\bcheck-?ups?\b/, 1.2]]],
  ["schedule", [[/\bschedule\b|\bagenda\b|\bto-?do\b|\btasks?\b|\bplan for\b|\bwhat'?s on\b/, 1.3], [/\btoday\b|\btomorrow\b/, 0.6], [/\bwhat (?:does|do|will) \w+ (?:usually |normally )?do (?:after|before|in the|this) (?:school|afternoon|evening|morning)\b/, 2]]],
  ["discrepancies", [[/\bdiscrepanc\w*|\bdisputed\b|\bdisagree\w*|\bsources? (?:differ|conflict)\b/, 2]]],
  ["preferences", [[/\b(?:likes?|prefer\w*|enjoy\w*|dislikes?|favou?rite|routine|calm\w*|soothe|comfort\w*|communicat\w*|says? yes|says? no)\b/, 1.3], [/\bhow (?:does|do|can) \w+ (?:say|tell|show|communicate|ask)\b|\bwhat (?:helps|calms|upsets)\b/, 1.5], [/\b(?:talker|aac|communication (?:device|board|app)|speech device)\b/, 1.5]]],
];
// Ties go to the earlier, more specific intent in this order.
const ORDER = RULES.map(([k]) => k);

/**
 * @param {string} text
 * @param {{ patientNames?: string[], people?: object[], tasks?: object[], previous?: object|null, nowLocal?: string, today?: string, page?: object }} ctx
 */
// Care topics that make a statement worth a note: eating, sleep, mood, behaviour, activities, toileting,
// health, hygiene, equipment, school and therapy.
const CARE_NOTE =
  /\b(?:ate|eat\w*|food|lunch|dinner|breakfast|snack|drank|drink\w*|bottle|sleep\w*|slept|nap\w*|tired|awake|bed|mood|happy|sad|upset|cr(?:y|ied|ying)|calm\w*|angry|grumpy|laugh\w*|smil\w*|hit|kick\w*|bit|bite|scream\w*|tantrum|meltdown|play\w*|park|walk\w*|read\w*|music|game|tv|toilet\w*|potty|pee|poo\w*|wet|diaper|nappy|bath\w*|shower\w*|teeth|tooth|pain|hurt|fever|cough\w*|rash|sick|vomit\w*|medicine|meds|talker|word|words|headphones|wheelchair|walker|mat|beanbag|transfer|stretch\w*|exercise\w*|school|teacher|therapy|bus|homework)\b/;

export function interpret(text, { patientNames = [], people = [], tasks = [], previous = null, nowLocal = null, today = null, page = null } = {}) {
  const q = normalizeText(text).replace(/[“”]/g, '"').trim();
  const words = tokens(q);
  const frame = { intent: "unclear", slots: {}, confidence: 0, refers_to_previous: false, scores: {} };
  if (!words.length) return frame;

  // Pending question from the previous turn ("Want me to log that?" -> "yes").
  if (previous?.pending && (yes.test(q) || no.test(q))) return { ...frame, intent: "confirm_pending", confidence: 1, slots: { answer: yes.test(q) ? "yes" : "no", pending: previous.pending }, refers_to_previous: true };
  if (ack.test(q)) return { ...frame, intent: "ack", confidence: 1 };

  // Short follow-ups take their subject from the previous answer: "and after that?", "why?",
  // "what about tomorrow?". Without a previous answer to lean on they fall through to the rules.
  if (previous) {
    const ptask = previous.slots?.task ?? null;
    if (/^(?:(?:and|but|so|ok|okay)\s+)?(?:after that|and then|then what|what(?:'s| is| comes| happens)? (?:after|next after) (?:that|this|it))\s*[?.!]*$/.test(q))
      return { ...frame, intent: ptask ? "after" : "next", confidence: 1, refers_to_previous: true, slots: ptask ? { task: ptask } : {} };
    if (ptask && /^(?:(?:and|but|so)\s+)?why(?: (?:is )?(?:that|it|this))?\s*[?.!]*$/.test(q))
      return { ...frame, intent: "why", confidence: 1, refers_to_previous: true, slots: { task: ptask } };
    const about = q.match(/^(?:(?:and|but|so)\s+)?(?:what|how) about (.+?)\s*[?.!]*$|^and (tomorrow|tonight|today)\s*[?.!]*$/);
    const day = about ? resolveDatePhrase(about[1] ?? about[2], today || (nowLocal || "").slice(0, 10)) : null;
    if (day?.date && ["when", "why", "schedule", "next"].includes(previous.intent))
      return { ...frame, intent: previous.intent === "next" ? "schedule" : previous.intent, confidence: 1, refers_to_previous: true, slots: { date: day.date, ...(ptask ? { task_phrase: ptask.title } : {}) } };
  }

  // "He likes to sit by the window and watch birds" tells the family something new: offer to add it to
  // today's notes. Only a question ("what does he like?") lists the recorded preferences.
  const aboutChild = `(?:he|she|they|${patientNames.map((n) => normalizeText(n).split(/\s+/)[0]).filter(Boolean).map((n) => n.replace(/[^a-z]/g, "")).join("|") || "he"})`;
  if (
    new RegExp(`^${aboutChild}\\s+(?:really\\s+|also\\s+|just\\s+|always\\s+)?(?:likes|loves|enjoys|enjoyed|liked|loved|prefers|preferred|hates|hated|dislikes|disliked|is into|was into|had fun)\\b`).test(q) &&
    !/\?\s*$/.test(q)
  )
    return { ...frame, intent: "note", confidence: 0.9, slots: { body: text.trim() } };

  const helpers = people.filter(p => !patientNames.some(n => normalizeText(n) === normalizeText(p.name).split(" ")[0]));
  const reply = previous?.slots?.ask_helper && helperReply(q, helpers);
  const change = reply ? { person: reply } : availabilityChange(q, helpers, previous?.slots?.person);
  const peopleHit = change ? (change.person ? [change.person] : []) : matchPeople(text, helpers);
  const mentionsPatient = patientNames.some((n) => n && words.includes(normalizeText(n)));
  const scores = {};
  for (const [intent, cues] of RULES) for (const [re, w] of cues) if (re.test(q)) scores[intent] = (scores[intent] || 0) + w;

  if (change) scores.person_unavailable = 5;
  // Entity-aware adjustments.
  if (peopleHit.length) {
    if (scores.who_is) scores.who_is += 1;
    if (scores.contact) scores.contact += 0.5;
    if (scores.about && !mentionsPatient) scores.who_is = (scores.who_is || 0) + scores.about;
  } else {
    if (!mentionsPatient) delete scores.who_is;
  }
  if (scores.who_is && mentionsPatient && !peopleHit.length) scores.about = (scores.about || 0) + scores.who_is;
  if (scores.about && !(mentionsPatient || /\b(?:her|him|them|this person|the person|my (?:son|daughter|child|kid|mom|mother|dad|father|grand\w+))\b/.test(q))) delete scores.about;
  if (scores.delay) delete scores.appointments; // "the appointment ran late" is about the delay, not the list
  if (scores.delay && scores.schedule) delete scores.schedule;
  if (scores.next) delete scores.schedule;
  if (scores.observation) {
    delete scores.next; // "she seems tired, what should I do" is an observation first
    delete scores.preferences;
  }
  if (scores.meal_check) delete scores.medications;
  // "games on the tablet" is a screen, not a medicine.
  if (/\b(?:on|with) (?:the|his|her|their|a|my) tablet\b|\btablet (?:games?|time|screen)\b|\bgames?\b[^.?!]{0,20}\btablet\b/.test(q)) delete scores.medications;
  if (scores.source) delete scores.exercises, delete scores.medications;
  if (scores.log || scores.remember) for (const k of Object.keys(scores)) if (k !== "log" && k !== "remember") delete scores[k];

  // Slots.
  const delay = parseDelay(q);
  if (delay) frame.slots.delay_minutes = delay;
  const endedAt = q.match(/\b(?:ended|finished|done|over|got (?:home|back)|back) (?:at|by) ([0-9: ]+(?:am|pm)?|noon)/);
  if (endedAt) frame.slots.actual_clock = findClock(`at ${endedAt[1]}`);
  const bare = q.match(/\b(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))(?![\w])/);
  const clock = findClock(q.match(/^\d/) ? `at ${q}` : q) ?? (bare ? findClock(`at ${bare[1]}`) : null);
  if (clock && !endedAt) frame.slots.time = clock;
  const day = resolveDatePhrase(text, today || (nowLocal || "").slice(0, 10));
  if (reply && previous.slots.date) frame.slots.date = previous.slots.date;
  if (day?.date) frame.slots.date = day.date;
  if (scores.before_task) frame.slots.before_phrase = q.match(/\bbefore\s+(?:the\s+|his\s+|her\s+|their\s+)?(.+?)\s*[?.!]*$/)?.[1] ?? null;
  const part = dayPart(q);
  if (part) frame.slots.day_part = part;
  if (peopleHit.length) frame.slots.person = peopleHit[0];
  else if (change) {
    frame.slots.unnamed_person = true;
    if (change.ambiguous) frame.slots.ambiguous_person = true;
    if (change.multiple) frame.slots.multiple = true;
    if (change.disruption) frame.slots.disruption = true;
    frame.slots.ask_helper = true;
  }
  // Task reference: the words between the verb and "to/at" for a move, else the whole message.
  const moveTarget = q.match(/\b(?:move|reschedule|push|shift|postpone|bring forward|change)\s+(?:back\s+)?(.+?)\s+(?:to|until|till|for|on|at|by)\s+/);
  const delaySubject = scores.delay ? q.match(/^(?:so\s+|well\s+|um\s+)?(.+?)\s+(?:ran|running|run|went|is|was|are|were|got|came|started)\b/) : null;
  const phrase = moveTarget ? moveTarget[1] : delaySubject ? delaySubject[1] : q;
  if (tasks.length && (scores.move || scores.delay || scores.next || /\b(?:it|that)\b/.test(q))) {
    let hits = matchTasks(phrase, tasks, { patientNames, nowLocal });
    // "her 8pm meds": a clock inside the reference picks the occurrence at that time.
    const at = phrase.match(/\b(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))/);
    const atClock = at ? findClock(`at ${at[1]}`) : null;
    if (atClock && hits.length > 1) {
      const sameTime = hits.filter((t) => String(t.start_at).slice(11, 16) === atClock);
      if (sameTime.length) hits = sameTime;
    }
    if (hits.length === 1 || (hits.length > 1 && new Set(hits.map((t) => t.title)).size === 1)) frame.slots.task = hits[0];
    else if (hits.length > 1) frame.slots.task_candidates = hits.slice(0, 3);
  }

  // Follow-up: "actually make it 4pm", "move it to 3", "it was more like an hour".
  const refersBack = /\b(?:it|that one|that|this one|instead|actually|make it|rather)\b/.test(q) && !frame.slots.task;
  if (previous && refersBack && (frame.slots.time || frame.slots.date || frame.slots.delay_minutes || frame.slots.actual_clock)) {
    if (previous.intent === "move" && previous.slots?.task) {
      scores.move = Math.max(scores.move || 0, 3);
      frame.slots.task = previous.slots.task;
      frame.slots.date ??= previous.slots.date;
      frame.refers_to_previous = true;
    } else if (previous.intent === "delay" && previous.slots?.task) {
      scores.delay = Math.max(scores.delay || 0, 3);
      frame.slots.task = previous.slots.task;
      frame.refers_to_previous = true;
    }
  }

  if (refersBack && (frame.slots.time || frame.slots.date) && !frame.refers_to_previous && previous?.pending?.kind === "move_task") {
    // "make it 4pm" while Saathi is still asking which task: keep the new time, ask again.
    scores.move = Math.max(scores.move || 0, 3);
    frame.slots.task_candidates = previous.pending.candidates;
    frame.refers_to_previous = true;
  }
  // "If the bus comes at 3:40 instead, will snack and stretches still fit?": a what-if delay of that
  // activity, answered by the delay planner (what still fits, what moves) without changing anything.
  const whatIf = q.match(/^(?:so |and |but )?(?:what if|if) (?:the |his |her )?(.+?) (?:comes|arrives|starts|gets here|ends|finishes|runs|is) (?:at|until|till|to) /);
  if (whatIf && frame.slots.time && tasks.length && !frame.slots.delay_minutes) {
    const hits = matchTasks(whatIf[1], tasks, { patientNames, nowLocal });
    if (hits.length === 1) {
      const toMin = (hhmm) => Number(String(hhmm).slice(0, 2)) * 60 + Number(String(hhmm).slice(3, 5));
      let mins = toMin(frame.slots.time) - toMin(String(hits[0].start_at).slice(11, 16));
      if (mins < 0 && toMin(frame.slots.time) < 720) mins += 720; // a bare "3:40" next to a 3:20 PM bus
      if (mins > 0 && mins <= 240) {
        frame.slots.task = hits[0];
        frame.slots.delay_minutes = mins;
        delete frame.slots.time;
        scores.delay = Math.max(scores.delay || 0, 3);
      }
    }
  }
  // Pick the best-scoring intent; ties go to the more specific (earlier) one.
  let best = null;
  for (const k of ORDER) if (scores[k] && (!best || scores[k] > scores[best])) best = k;
  frame.scores = scores;
  if (best && scores[best] >= 1) {
    frame.intent = best;
    frame.confidence = Math.min(1, scores[best] / 2.5);
    return frame;
  }

  // Nothing matched: tell apart "outside what Saathi does" from text that can't be read.
  const known = words.filter((w) => STOP.has(w) || CARE.test(w));
  const mash = words.filter((w) => /^[a-z]+$/.test(w) && mashed(w) && !STOP.has(w));
  if (!known.length && (mash.length || words.every((w) => w.length <= 2 || /^[^a-z]+$/.test(w)))) return { ...frame, intent: "unclear", confidence: 0.9, scores, slots: { reason: "unreadable" } };
  // "Who is Ms. Whitfield?" names someone outside the contact list (a teacher who wrote today's note):
  // search the notes rather than calling it out of scope.
  const namedWho = /\bwho(?:'s| is| was)\s+(?:(?:ms|mr|mrs|miss|dr)\.?\s+)?[A-Z][a-z]/.test(text);
  const careRelated = CARE.test(q) || peopleHit.length || mentionsPatient || namedWho || (page?.path && /\b(?:this|these|it)\b/.test(q));
  // A question can sit inside a statement with no "?" ("He wants to watch TV is that ok"), and "he keeps
  // asking for his iPad" asks what to do. Neither is a note for the family.
  const embedded = /\b(?:is (?:that|it|this) (?:ok|okay|alright|all right|fine|allowed|safe)|(?:can|could|may|should) (?:he|she|they|i|we)\b|(?:is|are) (?:he|she|they) allowed|am i allowed|what (?:do|should|can) (?:i|we) do|any ideas)\b|\b(?:is|are|keeps?|kept|was|been) asking (?:for|to|me for)\b/.test(q);
  const isQuestion = embedded || /\?\s*$/.test(q) || /^(?:what|whats|who|when|where|why|how|which|can|could|would|should|is|are|do|does|did|will|tell|show|give|find|book|order|buy|play|write)\b/.test(q);
  // A statement about the day ("the fall mat arrived", "she had a good nap") is worth a note.
  // Statements start with who or what they are about; commands ("finalize the report") are not notes.
  const statement = /^(?:she|he|they|i|we|my|our|the|his|her|their|there|today|this|just|so|also)\b/.test(q) || mentionsPatient || peopleHit.length > 0;
  // Only an observation about the child's care is worth a note; "my car broke down" is acknowledged, not saved.
  const careNote = /^(?:she|he|they|his|her|their)\b/.test(q) || mentionsPatient || peopleHit.length > 0 || CARE_NOTE.test(q);
  if (!isQuestion && statement && words.length >= 3 && !(refersBack && (frame.slots.time || frame.slots.date)))
    return careNote ? { ...frame, intent: "note", confidence: 0.85, scores, slots: { ...frame.slots, body: text.trim() } } : { ...frame, intent: "ack", confidence: 0.85, scores };
  if (refersBack && (frame.slots.time || frame.slots.date)) return { ...frame, intent: "unclear", confidence: 0.9, scores, slots: { ...frame.slots, reason: "what_to_move" } };
  if (!careRelated) return { ...frame, intent: "out_of_scope", confidence: 0.8, scores };
  return { ...frame, intent: "unclear", confidence: 0.5, scores, slots: { ...frame.slots, reason: "not_supported" } };
}

/** Compact, JSON-safe copy of a frame to store with the assistant message (for the next turn). */
export function storableFrame(frame, extra = {}) {
  const task = frame.slots?.task;
  return {
    intent: frame.intent,
    slots: {
      ...(task ? { task: { id: task.id, title: task.title, start_at: task.start_at, category: task.category } } : {}),
      ...(frame.intent === "person_unavailable" && frame.slots?.ask_helper ? { ask_helper: true } : {}),
      ...(frame.intent === "personal_question" && frame.slots?.interaction ? { interaction: frame.slots.interaction } : {}),
      ...(frame.intent === "profile" ? { offset: frame.slots?.offset || 0, topic: frame.slots?.topic } : {}),
      ...(frame.slots?.date ? { date: frame.slots.date } : {}),
      ...(frame.intent === "focused_notes" && frame.slots?.focus === "school" ? { focus: "school" } : {}),
      ...(frame.slots?.school_day ? { school_day: true } : {}),
      ...(frame.slots?.delay_minutes ? { delay_minutes: frame.slots.delay_minutes } : {}),
      ...(frame.slots?.outing ? { outing: frame.slots.outing } : {}),
      ...(frame.slots?.person?.name ? { person: { id: frame.slots.person.id, name: frame.slots.person.name, relationship: frame.slots.person.relationship ?? null, kind: frame.slots.person.kind ?? null } } : {}),
    },
    ...extra,
  };
}
