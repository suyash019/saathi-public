// General guidance for everyday, low-risk activities the family's notes don't cover ("can he watch
// TV?"). Each line says what the cited page says, for most children; it is never a yes, never the
// family's rule, and is always shown with a ready-to-send text to the family. The family's own notes
// always win: guidance is only used when no approved note covers the topic.
//
// Sources were fetched and read on 2026-11-28; each line paraphrases that page closely. Topics with no
// verified source get no guidance (only the text to the family):
//   TODO(Varun): music, clothes/weather, a friend coming over, homework. Find and verify a source first.
//
// Never add guidance for medicine, health, allergies, food or safety: those have their own routes.

const AAP = "American Academy of Pediatrics (HealthyChildren.org)";
export const GUIDANCE = [
  {
    id: "screens",
    match: /\b(tv|television|telly|cartoons?|shows?|movies?|films?|youtube|screens?|screen time|ipad|tablet games?|video games?|games? on (?:the|his|her|a) (?:tablet|ipad|phone|console)|console|phone games?)\b/i,
    line: "For most children, families agree screen-free times (such as at dinner, during homework and before bed) and keep to one screen at a time.",
    tips: ["Turn autoplay off so it's easy to stop, and keep room for other activities."],
    ask: (m) => (/video games?|console|phone games?|games? on/i.test(m) ? "play video games" : /cartoons?|shows?|movies?|films?|youtube/i.test(m) ? `watch ${m.toLowerCase()}` : "watch some TV"),
    source: { title: "How to Make a Family Media Plan", publisher: AAP, url: "https://www.healthychildren.org/English/family-life/Media/Pages/How-to-Make-a-Family-Media-Use-Plan.aspx" },
  },
  {
    id: "outdoors",
    match: /\b(outside|outdoors?|garden|yard|backyard|playground|fresh air|chalk|scavenger hunt)\b/i,
    line: "For most children, playing outside is good in many ways: children play harder outdoors and need daily chances to do so.",
    tips: [],
    ask: (m) => (/garden|yard|backyard|playground/i.test(m) ? `spend time in the ${m.toLowerCase()}` : "spend time outside"),
    source: { title: "Playing Outside: Why It's Important for Kids", publisher: AAP, url: "https://www.healthychildren.org/English/family-life/power-of-play/Pages/playing-outside-why-its-important-for-kids.aspx" },
  },
  {
    id: "active",
    match: /\b(run around|running around|exercise|sports?|ball games?|kick (?:a|the) ball|bike|cycling|scooter|dance|dancing|active)\b/i,
    line: "For most children aged 6 to 17, being active for at least 60 minutes every day is recommended, doing activities they enjoy.",
    tips: [],
    ask: (m) => `do something active (${m.toLowerCase()})`,
    source: { title: "Child Activity: An Overview", publisher: "U.S. Centers for Disease Control and Prevention", url: "https://www.cdc.gov/physical-activity-basics/guidelines/children.html" },
  },
  {
    id: "play",
    match: /\b(play(?:ing)? with (?:his |her |their |the )?(?:toys?|lego|legos|blocks|cars|trains|dolls|figures)|toys?|lego|legos|blocks|building|puzzles?|board games?|draw(?:ing)?|crayons?|colou?ring|paint(?:ing)?|crafts?|play-?doh|pretend play|dress(?:ing)? up)\b/i,
    line: "For most children, play is essential to health and development: it builds social, thinking, language and self-control skills.",
    tips: [],
    ask: (m) => `play with ${m.toLowerCase().replace(/^play(?:ing)? with (?:his |her |their |the )?/, "")}`.replace(/with (draw(?:ing)?|crayons?|colou?ring|paint(?:ing)?)$/, "do some drawing"),
    source: { title: "Power of Play", publisher: AAP, url: "https://www.healthychildren.org/English/family-life/power-of-play/Pages/default.aspx" },
  },
  {
    id: "reading",
    // "book" as a noun only: "book me a flight" is not reading.
    match: /\b(read(?:ing)?|stor(?:y|ies)|storybooks?|books|(?:a|the|his|her|their|this|that|new|picture) book)\b(?!\s+(?:me|us|them|a|an|the)\b)/i,
    line: "For most children, reading together works well as a conversation: use the book to start talking and ask \"What do you think happens next?\"",
    tips: ["After the story, act out a scene together."],
    ask: () => "read a book together",
    source: { title: "Playful Reading Tips: 4 Ways to Engage Your Child in the Magic of Books", publisher: AAP, url: "https://www.healthychildren.org/English/family-life/power-of-play/Pages/playful-reading-tips-ways-to-engage-your-child-in-the-magic-of-books.aspx" },
  },
  {
    id: "rest",
    match: /\b(nap|naps|rest|lie down|quiet time|sleep|bed ?time|go to bed)\b/i,
    line: "For most children, a regular bedtime routine helps, with screens turned off at least an hour before bed.",
    tips: [],
    ask: (m) => (/bed ?time|go to bed|sleep/i.test(m) ? "go to bed at the usual time" : "have a rest"),
    source: { title: "Healthy Sleep Habits: How Many Hours Does Your Child Need?", publisher: AAP, url: "https://www.healthychildren.org/English/healthy-living/sleep/Pages/healthy-sleep-habits-how-many-hours-does-your-child-need.aspx" },
  },
];

// Questions about these never get general guidance, whatever else they mention.
const NEVER = /\b(medic\w*|meds?|pills?|tablets?(?! games?)|dose|doses|baclofen|allerg\w*|epi-?pen|sick|fever|pain|hurt\w*|injur\w*|bleed\w*|breath\w*|seizure|eat|eating|food|snacks?|drink\w*|juice|candy|sweets?|chocolate|safe|dangerous|alone|roof|fire|knife|street|bath|pool|seat ?belt|brakes)\b/i;

/** The guidance entry for this question, with the matched words, or null. */
export function guidanceFor(text) {
  const t = String(text ?? "");
  if (NEVER.test(t)) return null;
  for (const g of GUIDANCE) {
    const m = t.match(g.match);
    if (m) return { ...g, matched: m[0], askPhrase: g.ask(m[0]) };
  }
  return null;
}

// A cut-off last word ("Can I watch T"): which topic the letters could start, given the verb used.
const SHORT_TOPICS = [
  { id: "screens", verbs: /\b(?:watch|see|view)\b/, words: ["TV", "television", "tablet", "cartoons", "movie", "youtube", "screen"] },
  { id: "reading", verbs: /\b(?:read)\b/, words: ["book", "story"] },
  { id: "play", verbs: /\b(?:play|build|draw|colou?r)\b/, words: ["toys", "lego", "blocks", "puzzle", "drawing", "crayons"] },
  { id: "outdoors", verbs: /\b(?:go|play)\b/, words: ["outside", "garden", "yard", "playground"] },
];
const NOT_A_FRAGMENT = new Set("i a an to it of at on in is me my we he us or so ok be do go no up by am pm hi oh".split(" "));

/**
 * A 1-2 letter last word that looks cut off. Returns { from, to } when exactly one topic fits the verb
 * and the letters ("watch T" -> "TV"), { from, options } when several fit, or null. Conservative: only
 * the last word, only with a matching verb, never a real short word.
 */
export function guessShortTopic(text) {
  const t = String(text ?? "").trim();
  const m = t.match(/\b([A-Za-z]{1,2})\s*[?.!]*$/);
  if (!m || NOT_A_FRAGMENT.has(m[1].toLowerCase())) return null;
  const frag = m[1].toLowerCase();
  const hits = SHORT_TOPICS.filter((s) => s.verbs.test(t.toLowerCase())).flatMap((s) => s.words.filter((w) => w.toLowerCase().startsWith(frag)).map((w) => ({ id: s.id, w })));
  const ids = [...new Set(hits.map((h) => h.id))];
  if (!hits.length) return null;
  if (ids.length === 1) return { from: m[1], to: hits[0].w };
  return { from: m[1], options: ids.map((id) => hits.find((h) => h.id === id).w) };
}

/** A short, plain text for the caregiver to send: no links, at most 200 characters. */
export function draftText(text) {
  const clean = String(text ?? "")
    .replace(/https?:\/\/\S+|www\.\S+/gi, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 200 ? `${clean.slice(0, 197).trimEnd()}...` : clean;
}
