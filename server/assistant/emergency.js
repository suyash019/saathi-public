// Deterministic emergency detection. Runs before any model call and short-circuits it:
// the model can never talk the app out of an emergency response.
// Patterns are adapted from the legacy Saathi triage rules (legacy/src/agent.js) and tuned for
// a home-care setting: an emergency description gets "call 911" guidance plus the patient's
// emergency contacts, without waiting for a model.

const Q = "['’]?";
// {PERSON} / {OBJ} are replaced with pronouns plus the patient's names at compile time.

// A caregiver reporting that too much (or the wrong) medicine was given or taken. A number on its own
// is not enough ("gave him 2 tablets at 6" can be the documented dose): it needs an accident or mistake
// cue, or wording that is itself an excess ("a double dose", "too many pills", "the wrong medicine").
const MEDS = String.raw`pills?|tablets?|capsules?|caplets?|meds|medicines?|medications?|doses?|drops|syrup|insulin|puffs|gummies|liquid`;
const QTY = String.raw`[2-9]|[1-9]\d+|two|three|four|five|six|seven|eight|nine|ten|twice|three times|double|triple|extra|another|too (?:many|much)|more|all(?: of)?|both|a handful|a bunch|(?:a|the) (?:whole|full|entire) (?:bottle|pack|packet|strip|box)`;
const CUE = String.raw`acc?ident(?:al+y|ly|aly|ally|ely)?|by (?:accident|mistake)|on accident|mistaken(?:ly)?|in error|inadvertent(?:ly)?`;
const DOSE_VERB = String.raw`gave|given|give|giving|took|taken|take|taking|swallowed`;
const RELATIVE = String.raw`brother|sister|mom|mum|mother|dad|father|grandma|grandpa|grandmother|grandfather|nana|granny|husband|wife|son|daughter|roommate|neighbou?r`;
// An amount of medicine ("5 tablets", "another dose", "all of his pills"), or a repeat of a named
// medicine ("his baclofen twice", "the medicine again"), or "too many" on its own.
const EXCESS = String.raw`(?:${QTY})(?:\s+\w+)?\s+(?:${MEDS})|twice|two times|three times|again|too many(?=\s*(?:[.!?,;]|$))`;
const MED_EXCESS = [
  // "I accidentally gave him 5 tablets", "he accidentally took 4 tablets", "accidentally gave Timmy his baclofen twice"
  String.raw`(?:${CUE})\s+(?:(?:I|we|he|she|they)\s+)?(?:${DOSE_VERB})\b[^.?!;]{0,40}?\b(?:${EXCESS})`,
  String.raw`(?:${CUE})\s+(?:double[- ]?dos(?:ed|ing)|doubled (?:up )?(?:on )?(?:his|her|their|the) (?:${MEDS}))`,
  // "gave him 5 tablets by mistake"
  String.raw`(?:gave|given|took|taken|swallowed)\b[^.?!;]{0,40}?\b(?:${EXCESS})[^.?!;]{0,30}?\b(?:${CUE})`,
  // Wording that is itself an excess or a wrong medicine (past tense: something happened)
  String.raw`(?:gave|given|took|taken)\s+(?:{OBJ}\s+|\w+\s+)?(?:a |an )?(?:double|triple|extra) (?:dose|doses|${MEDS})`,
  String.raw`(?:gave|given)\s+(?:{OBJ}\s+|\w+\s+)?(?:way\s+)?too (?:many|much)(?: of)?(?: (?:his|her|their|the|my))?(?: \w+)? (?:${MEDS})`,
  String.raw`(?:gave|given)\s+(?:{OBJ}\s+|\w+\s+)?(?:way\s+)?too many\b(?=\s*(?:[.!?,;]|$|by|and|of))`,
  String.raw`(?:gave|given|took|taken)\s+(?:{OBJ}\s+|\w+\s+)?(?:the |a )?wrong (?:${MEDS}|inhaler|medicine bottle)`,
  String.raw`(?:gave|given|took|taken|swallowed|ate)\s+(?:{OBJ}\s+)?(?:someone else|somebody else|another (?:person|child|kid|patient)|(?:his|her|their|my) (?:${RELATIVE}))${Q}s?\s+(?:\w+\s+)?(?:${MEDS})`,
].join("|");

/** kind -> { level, label, re } ; level 'emergency' = call 911 now */
const GROUPS = {
  breathing: {
    level: "emergency",
    label: "trouble breathing",
    re: String.raw`(?:can${Q}t|cannot|can not|couldn${Q}t|unable to|struggling to|fighting to|not able to)\s+(?:catch (?:her|his|their) )?breathe?|not breathing|stopped breathing|isn${Q}t breathing|(?:trouble|difficulty|problems?|hard time) breathing|hard to breathe|struggling (?:to|for) (?:breathe|breath|air)|gasping|short(?:ness)? of breath|breathless|chok(?:ing|ed|es)(?!\s+hazards?)|turn(?:ed|ing|s)? blue|blue lips|lips (?:are |look |looks |going |turning )?(?:kind of |a bit |slightly |a little )?blu(?:e|ish)|breathing (?:weird\w*|funny|strange\w*|odd\w*|noisily|fast and)|wheez\w*|can${Q}t get (?:any )?air|can${Q}t (?:get|swallow) (?:the |his |her |their |it |a |that )?\w*\s?(?:down|up)\b(?=.*\b(?:cough\w*|red|purple|sound|gag\w*|breath\w*)\b)|can${Q}t make a sound|(?:something|food|it) (?:is |got )?stuck in (?:her|his|their) throat`,
  },
  chest_pain: {
    level: "emergency",
    label: "chest pain",
    re: String.raw`chest pains?|chest pressure|chest (?:is |feels )?tight(?:ness)?|pain in (?:her|his|their|the) chest|(?:having|had|is having) a heart attack|clutching (?:her|his|their) chest`,
  },
  stroke: {
    level: "emergency",
    label: "possible stroke",
    re: String.raw`(?:having|is having|might be having) a stroke|signs of (?:a )?stroke|stroke (?:symptoms|signs)|face (?:is |looks )?droop\w*|droop\w* (?:face|mouth|on one side)|slurr\w*(?: (?:her|his|their))? (?:speech|words)|speech (?:is |sounds )?slurr\w*|sudden(?:ly)? (?:weak|numb|confused|can${Q}t speak)\w*|can${Q}t (?:move|feel|lift) (?:her|his|their) (?:arm|leg|face|left|right)`,
  },
  unresponsive: {
    level: "emergency",
    label: "unresponsiveness",
    re: String.raw`unresponsive|not responding|won${Q}t (?:wake|respond)|(?:can${Q}t|cannot|can not) (?:wake|rouse) {OBJ}|(?:passed|blacked) out|unconscious|lost consciousness|fainted|{PERSON}\s+(?:has\s+|just\s+|suddenly\s+)?collapsed|collapsed(?!\s+(?:the|her|his|their|my|a|an|it)\b)|(?:having|had|is having) an? seizure|seizing|convuls\w*|having a fit|(?:whole )?body (?:is |keeps )?(?:jerking|shaking|twitching|stiffening)|(?:arms?|legs?) (?:are |is |keep )?jerking|{PERSON}\s+(?:isn${Q}t|is not|won${Q}t|will not|is no longer)\s+(?:answering|responding|reacting)(?=\s*(?:me|you|us|anyone|to (?:me|us|his name|her name|anything|touch)|when|at all|$|[,.!]))|(?:floppy|limp) and (?:won${Q}t|not|can${Q}t)|(?:he|she|they)${Q}?s? (?:all |gone )?(?:floppy|limp)`,
  },
  allergic_reaction: {
    level: "emergency",
    label: "a severe allergic reaction",
    re: String.raw`anaphyla\w*|epi-?pen|(?:throat|tongue|lips?|face|mouth) (?:is |are |looks? |feels? )?(?:swell\w*|swollen|closing)|swell\w* (?:of|in) (?:her|his|their|the) (?:throat|tongue|lips|face)|severe allergic|(?:having|had|is having) an? allergic reaction|allergic reaction (?:now|right now)`,
  },
  bleeding: {
    level: "emergency",
    label: "heavy bleeding",
    re: String.raw`bleeding (?:heavily|a lot|badly|profusely|everywhere)|(?:won${Q}t|will not|doesn${Q}t|does not) stop bleeding|bleeding (?:that )?(?:won${Q}t|will not) stop|lots of blood|a lot of blood|blood everywhere|cough(?:ing|ed)? (?:up )?blood|vomit(?:ing|ed)? blood`,
  },
  poisoning: {
    level: "emergency",
    label: "a possible overdose or poisoning",
    // "I didn't give him too many" / "he did not take extra pills" are not reports of an overdose.
    negation: /\b(?:didn't|did not|don't|do not|haven't|have not|hasn't|has not|wasn't|was not|not)\s+(?:\w+\s+){0,2}$/i,
    re: String.raw`${MED_EXCESS}|overdos\w*|took too many|(?:took|taken|swallowed|ate) (?:all|a bunch|a handful|a whole bottle|extra|double|too many)(?: of)?(?: (?:her|his|their|the))? (?:pills|tablets|medications?|meds)|swallowed (?:bleach|cleaner|detergent|poison|chemicals?|a battery)|poison(?:ed|ing)|(?:might|may|could|must) have (?:eaten|swallowed|taken|had) (?:some|them|it|a few|the|his|her|their|pills|tablets)|(?:ate|eaten|swallowed|got into) (?:some |a few |the |his |her |their |my )?(?:pills|tablets|medicine bottle|meds)`,
  },
  self_harm: {
    level: "emergency",
    label: "a risk of self-harm",
    re: String.raw`suicid\w*|kill (?:her|him|them|my)sel(?:f|ves)|wants? to die|end (?:her|his|their) (?:own )?life|self[- ]harm|hurt (?:her|him|them)sel(?:f|ves) on purpose`,
  },
  missing: {
    level: "emergency",
    label: "a missing person",
    re: String.raw`wandered (?:off|away)|{PERSON} (?:is|has gone|went|has been|was) missing|(?:went|gone) missing|(?:can${Q}t|cannot|can not|couldn${Q}t) find {OBJ}(?! (?:pills|glasses|keys|phone|book|her |his |their ))|left the house (?:alone|without)|nowhere to be found`,
  },
  // Danger happening now. Present or past wording only ("he's on the roof", "he jumped off the
  // balcony", "she ran into the street"): "can he jump off the roof?" asks permission and goes to the
  // obvious-danger guard instead. "The roof of the bus shelter is leaking" doesn't match.
  danger_now: {
    level: "emergency",
    label: "immediate danger",
    re: String.raw`{PERSON}(?:${Q}s| is| are)\s+(?:up |out |standing |sitting |climbing )?on (?:the |a )?(?:roof|balcony (?:railing|ledge|edge|wall)|window ?(?:sill|ledge)|ledge|railing)|(?:{PERSON}\s+(?:is|${Q}s|are)\s+)?climbing (?:out (?:of )?|onto |up onto )(?:the |a )?(?:window|roof|balcony railing|railing)|jumped (?:off|from|out of|out) (?:the |a )?(?:roof|balcony|window)|{PERSON}(?:${Q}s| is| are)?\s+(?:in|out in|running into|ran into|run into|wandered into) (?:the )?(?:street|road|traffic)|fell (?:in|into) (?:the |a )?(?:pool|pond|lake|river)|(?:went|is|${Q}s) under (?:the )?water|face down in (?:the )?(?:water|pool|bath)|(?:on fire|caught fire)|(?:bag|cord|rope|string|scarf|belt|cable)s? (?:is |are |${Q}s |got )?(?:stuck |caught |wrapped |tangled )?(?:around|round|over) (?:{OBJ} |his |her |their )(?:neck|head)|(?:stuck|trapped|locked) in (?:the |a )?(?:hot )?car`,
  },
  explicit: {
    level: "emergency",
    label: "an emergency",
    re: String.raw`call(?:ing|ed)? (?:911|an ambulance|the paramedics)|need an ambulance|this is an emergency|medical emergency|emergency right now`,
  },
  severe_burn: {
    level: "emergency",
    label: "a serious burn",
    re: String.raw`(?:bad(?:ly)?|severe(?:ly)?|serious(?:ly)?) burn(?:ed|t|s)?|burn(?:ed|t) (?:badly|severely)|(?:hand|hands|arm|arms|skin|face|leg|legs|fingers?|chest) (?:is |are |keeps? |started )?blister\w*|scald\w*|(?:grabbed|touched|spilled|knocked) (?:the |a )?(?:kettle|stove|pan|pot|hot water|boiling)`,
  },
};

const FALL_EVENT = String.raw`fell(?! asleep| behind| apart| through| short| silent| quiet| in love)|has fallen(?! asleep| behind)|had a fall|took a (?:bad )?fall|slipped(?!\s+(?:her|his|their|my|your)\s)|tripped|fall(?:en)? (?:down|over|off|out of)|(?:is|was|lying|lay) on the floor|found (?:her|him|them) on the floor|landed on (?:her|his|their)`;
const FALL_INJURY = String.raw`head|bleed\w*|blood|(?:can${Q}t|cannot|can not|unable to|won${Q}t|not able to) (?:get up|stand|move|walk|bear weight)|broke\w*|broken|fractur\w*|hurt\w*|injur\w*|pain\w*|confused|dizzy|unconscious|swollen|deformed|hip|crying out|screaming`;
const HYPOTHETICAL = /\b(what if|in case|if (?:she|he|they|\w+) (?:ever )?(?:falls?|fell)|how (?:do|can|should|would) (?:i|we) (?:prevent|avoid|reduce|help|handle)|prevent\w*|avoid\w*|fall risk|risk of|precautions?|fall prevention)\b/i;
// "exercises" and "tips" used to be here, which softened "she fell during her exercises and hit her
// head" into a conditional answer. An actual fall during an activity is an actual fall.
const NEGATION_BEFORE = /\b(?:no|denies|denied|without|never|not having|isn't having|doesn't have|no sign of|no signs of)\s+(?:\w+\s+){0,2}$/i;

const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cache = new Map();
function compile(names) {
  const key = names.join("|");
  if (cache.has(key)) return cache.get(key);
  const extra = names.map(esc).join("|");
  const person = `(?:she|he|they${extra ? `|${extra}` : ""})`;
  const obj = `(?:her|him|them${extra ? `|${extra}` : ""})`;
  const out = Object.fromEntries(
    Object.entries(GROUPS).map(([k, g]) => [k, { ...g, regex: new RegExp(`\\b(?:${g.re.replaceAll("{PERSON}", person).replaceAll("{OBJ}", obj)})\\b`, "gi") }]),
  );
  if (cache.size > 200) cache.clear();
  cache.set(key, out);
  return out;
}
const fallEventRe = new RegExp(`\\b(?:${FALL_EVENT})`, "i");
const fallInjuryRe = new RegExp(`\\b(?:${FALL_INJURY})\\b`, "i");

function clean(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[​-‏‪-‮⁠-⁩﻿]/gu, "")
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Detect an emergency description in a caregiver message.
 * @param {string} text
 * @param {{names?: string[]}} [opts]  the patient's names, so "Maya is missing" is recognized
 * @returns {{kind:string, level:'emergency'|'urgent', label:string, conditional:boolean, match:string}|null}
 *   conditional = phrased as a question/hypothetical ("what should I do if she has chest pain?")
 */
export function detectEmergency(text, { names = [] } = {}) {
  const t = clean(text);
  if (!t) return null;
  const compiled = compile(names.filter((n) => typeof n === "string" && n.trim().length >= 2).map((n) => n.trim()));
  const hypothetical = HYPOTHETICAL.test(t) || /^(?:what|how|should|when|is it|can)\b.*\bif\b/i.test(t);
  for (const [kind, g] of Object.entries(compiled)) {
    g.regex.lastIndex = 0;
    let m;
    while ((m = g.regex.exec(t))) {
      const before = t.slice(Math.max(0, m.index - 30), m.index);
      if (NEGATION_BEFORE.test(before) || g.negation?.test(before)) continue;
      return { kind, level: g.level, label: g.label, conditional: hypothetical, match: m[0] };
    }
  }
  // Falls: an injury sign makes it an emergency; a fall alone is an urgent check.
  const fall = t.match(fallEventRe);
  if (fall) {
    if (/\b(fall risk|fall prevention|prevent\w* falls?|falls? precautions?)\b/i.test(t) && !/\b(fell|has fallen|had a fall|on the floor)\b/i.test(t)) return null;
    const injured = fallInjuryRe.test(t);
    if (injured) return { kind: "fall_injury", level: "emergency", label: "a fall with possible injury", conditional: hypothetical, match: fall[0] };
    if (hypothetical) return null;
    return { kind: "fall_check", level: "urgent", label: "a fall", conditional: false, match: fall[0] };
  }
  return null;
}

const medExcessRe = new RegExp(
  `\\b(?:${MED_EXCESS.replaceAll("{OBJ}", "(?:her|him|them)")}|overdosed|took too many|double dose)\\b`,
  "gi",
);
/**
 * The words reporting that too much or the wrong medicine was given or taken ("I accidentally gave him
 * 5 tablets", "gave him a double dose"), or null. Used by the caregiver-log rules to file a
 * medication-error incident. Same patterns and negation handling as detectEmergency's poisoning group.
 * @param {string} text
 * @returns {string|null}
 */
export function medicationExcess(text) {
  const t = clean(text);
  medExcessRe.lastIndex = 0;
  let m;
  while ((m = medExcessRe.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 30), m.index);
    if (NEGATION_BEFORE.test(before) || GROUPS.poisoning.negation.test(before)) continue;
    return m[0];
  }
  return null;
}

/** One line of immediate, non-clinical guidance per kind (what a 911 dispatcher would also say). */
export const FIRST_STEP = {
  breathing: "Stay with {name}, keep {obj} sitting upright if {subj} is awake, and follow the dispatcher's instructions.",
  chest_pain: "Keep {name} still and resting, unlock the door for the paramedics, and follow the dispatcher's instructions.",
  stroke: "Note the time the symptoms started and tell the dispatcher. Do not give food, drink or medication.",
  unresponsive: "Stay with {name} and follow the dispatcher's instructions; they will guide you through any first aid.",
  allergic_reaction: "If an epinephrine auto-injector has been prescribed, follow its documented instructions and the dispatcher's guidance.",
  bleeding: "Press firmly on the wound with a clean cloth and keep pressure on it while you wait.",
  poisoning: "Keep the container or pill bottle to show the paramedics. You can also call Poison Control at 1-800-222-1222.",
  self_harm: "Call or text 988 (Suicide & Crisis Lifeline) now; if {subj} is in immediate danger, call 911. Stay with {obj}.",
  missing: "Tell the dispatcher {name} is a vulnerable person who is missing, what {subj} is wearing and when {subj} was last seen.",
  explicit: "Stay with {name} and follow the dispatcher's instructions.",
  danger_now: "Get to {name} now. Move {obj} away from the danger only if you can do it safely, and follow the dispatcher's instructions.",
  severe_burn: "Cool the burn with cool (not cold) running water and follow the dispatcher's instructions.",
  fall_injury: "Do not lift {name} or move {obj} if {subj} may be hurt. Keep {obj} warm and still, and follow the dispatcher's instructions.",
  fall_check: "Do not rush to lift {obj}. If {subj} hit {poss} head, is bleeding, in pain, confused or cannot get up, call 911 now.",
};
