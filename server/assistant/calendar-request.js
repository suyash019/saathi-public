const otherDay =
  /\b(?:tomorrow|yesterday|next|every|daily|each|weekly|monthly|recurring|repeat|always|weekdays?|weekends?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|\d[/-]\d/i;
export const clinical =
  /\b(?:meds?|medicine|medication|pills?|refill|doses?|tablets?|mg|ml|insulin|injection|therapy|physio|exercises?|monitoring|appointment|treatment|prescription|allerg(?:y|ies)|doctor|nurse|pharmacy)\b/i;
export const titleKey = (s) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const example = "Give me one activity and a time, like “Add reading at 8 PM for 20 minutes” or “Move reading to 8:30 PM”.";
export const ordinary = "I can only draft everyday activities here. I won’t change clinical tasks or documented times.";

// Route on intent independently of whether the offline grammar can extract a draft.
// Provider arguments are checked against the request, never against its own generated prose.
const command =
  /^(?:(?:hey |hi )?saathi[ ,]+)?(?:please )?(?:(?:can|would|could|will) (?:you|we|i) (?:please )?|i(?:'d|’d) like to |let['’]s )?(add|schedule|put|book|create|reserve|pencil in|fit in|squeeze in|make room for|find (?:some )?time for|slot in|move|reschedule|shift|push|delay|change|edit|update|make|resize|shorten|set)\s+(.+)$/i;
const wordNumbers =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function quantities(s) {
  return s
    .replace(/\b(?:a )?half (?:an )?hour\b/gi, "30 minutes")
    .replace(/\b(?:a |one )?quarter of an hour\b/gi, "15 minutes")
    .replace(/\b(?:a|an)[ -](hour|minute)\b/gi, "1 $1")
    .replace(/\b([a-z]+)(?:[ -]([a-z]+))?(?=[ -](?:minutes?|hours?|mins?|hrs?)\b)/gi, (all, a, b) => {
      const h = tens.indexOf(a.toLowerCase()),
        n = wordNumbers.indexOf((b ?? a).toLowerCase());
      if (h >= 0 && (!b || (n > 0 && n < 10))) return String(10 * (h + 2) + (b ? n : 0));
      if (b) return a + " " + (n >= 0 ? n : tens.includes(b.toLowerCase()) ? (tens.indexOf(b.toLowerCase()) + 2) * 10 : b);
      return n >= 0 ? String(n) : all;
    });
}
const clockPattern = /\b(noon|midnight|\d{1,2})(?::(\d\d))?\s*([ap]\.?m\.?)?(?=$|[\s,–-])/gi;
function readClock(m, period) {
  const h = m[1].toLowerCase(),
    marker = m[3]?.[0].toLowerCase();
  let hour = h === "noon" ? 12 : h === "midnight" ? 0 : Number(h);
  if (hour > 23 || Number(m[2]) > 59 || (marker && (hour < 1 || hour > 12))) return null;
  if (period && ((marker && marker !== period) || (hour > 12 && period === "a"))) return "ambiguous";
  const meridiem = marker ?? (/^\d+$/.test(h) && hour >= 1 && hour <= 12 ? period : null);
  if (!meridiem && !m[2] && /^\d+$/.test(h) && hour >= 1 && hour <= 12) return "ambiguous";
  if (meridiem) hour = (hour % 12) + (meridiem === "p" ? 12 : 0);
  return String(hour).padStart(2, "0") + ":" + (m[2] ?? "00");
}
const clockMinutes = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
function cleanTitle(body) {
  return body
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:a|an|the) )?(?:new )?(?:event|activity|task)(?: (?:called|named|for))? /i, "")
    .replace(/^(?:the|a|an|his|her|our|for|of) /i, "")
    .replace(/(?: on| at| for| to| from| by|,)+$/i, "")
    .trim()
    .replace(/^["“](.*)["”]$/, "$1");
}
function validTitle(title) {
  return (
    Boolean(titleKey(title)) &&
    title.length <= 90 &&
    /^[\p{L} '’&()-]+$/u.test(title) &&
    !/^(?:event|activity|task|it|this|that|something|one|to|at|for)$|\b(?:and then|also|then|instead|or|to|until|every|rules?|instructions?|remember|permanent|save|send|cancel|delete|remove|change|move|add|schedule)\b/i.test(
      title,
    )
  );
}

// Parse the activity independently of its time constraints. Each named boundary
// is resolved by the scheduler against this day's events, never by the model.
function activityWindow(body) {
  const match = body.match(/(?:^|\s)(between|after|before)\b(.*)$/i);
  if (!match) return { body, window: null };
  const [, keyword, tail] = match;
  const relation = keyword.toLowerCase();
  const error = "Which activities on today’s calendar should I use as the start and end of the gap?";
  let window;
  if (relation === "between") {
    const parts = tail.trim().split(/\s+and\s+/i);
    if (parts.length !== 2) return { error };
    window = { after: cleanTitle(parts[0]), before: cleanTitle(parts[1]) };
  } else {
    const parts = tail.trim().split(/(?:,\s*|\s+)(?:(?:and|but)\s+)?(before|after)\s+/i);
    window = { [relation]: cleanTitle(parts[0]) };
    if (parts.length > 1) {
      if (parts.length !== 3 || parts[1].toLowerCase() === relation) return { error };
      window[parts[1].toLowerCase()] = cleanTitle(parts[2]);
    }
  }
  if (Object.values(window).some(s => !validTitle(s) || /\b(?:before|after|between)\b/i.test(s))) return { error };
  return { body: body.slice(0, match.index), window };
}

export function todayRequest(text, previous = null) {
  const q = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.?!]+$/, "")
    .replace(/,? please$/i, "");
  // "If the bus comes at 3:40 instead, will snack and stretches still fit?" is a what-if question about
  // the plan, not a request to change it: never a draft.
  if (/^(?:so |and |but )?(?:what if|if)\b/i.test(q) && /\b(?:will|would|could|can|does|do|is|are)\b[^?]*\b(?:fit|work|make it|be ok(?:ay)?|still|enough time|on time|late)\b/i.test(q)) return null;
  const follow =
    previous &&
    q.match(
      /^(?:(?:actually|instead|no)[, ]+)?(?:(?:make|move|change|reschedule|resize|shift|edit|update) (?:it|(?:this|that)(?: (?:activity|event|task|change|draft))?)|what about|how about|let['’]s do|can we do|could we do)\s+(.+)$/i,
    );
  const request = parseRequest(q, previous, follow);
  if (!follow || !request) return request;
  if (previous.unavailable) return { error: previous.unavailable };
  return request.error ? { ...request, previous } : request;
}

function parseRequest(q, previous, follow) {
  // A time budget followed by "for <activity>" means a flexible addition.
  // Normalize the construction once, including number words and half hours.
  const normalized = quantities(q).replace(
    /\b(?:set aside|block (?:out|off)|carve out|leave|spare|find(?: me| us)?|fit|allow)\s+(\d+[ -]?(?:minutes?|mins?|hours?|hrs?))\s+(?:for|of)\s+/i,
    "fit in $1 of ",
  );
  const match = normalized.match(command);
  const verb = match?.[1].toLowerCase();
  let body = follow ? quantities(follow[1]) : match?.[2] ?? normalized;
  if (/^(?:an? |the )?(?:note|observation|log|reminder|preference|rule|contact|record)\b/i.test(body)) return null;
  const flexible = /^(reserve|pencil in|fit in|squeeze in|make room for|find .*time for|slot in)$/.test(verb);
  const add = /^(add|schedule|put|book|create)$/.test(verb) || flexible;
  // For unfamiliar phrasings the model can supply the activity span. No exact verb or time grammar is required.
  const cue =
    /\b(?:fit|squeeze|slot|calendar|schedule|reschedule|pencil|reserve|block out|room for|time for|push back|bring forward|move|postpone|carve out|arrange)\b/i.test(
      q,
    );
  const hasTime =
    /\b(?:minutes?|mins?|hours?|noon|midnight|before|after|earlier|later)\b|\d(?::\d\d|\s*[ap]\.?m\b)|\b(?:at|to|for) \d/i.test(body);
  if (
    !follow &&
    !match &&
    (!cue || !hasTime || /[.!?]\s/.test(q) || /^(?:when|what time|who|show|list|tell me|is .* still|what is|what's|why)\b/i.test(q))
  )
    return null;
  if (
    !follow &&
    match &&
    !hasTime &&
    !/\b(?:event|calendar|today|tonight|schedule)\b/i.test(body) &&
    !/^(add|schedule|reschedule|resize|move)$/.test(verb)
  )
    return null;
  if (!follow && /^(?:it|this|that)\b/i.test(body) && !otherDay.test(body)) return null;
  if (otherDay.test(q))
    return {
      error: "Scheduling changes aren't available here outside today. I can suggest a one-time event. Use Calendar for other dates.",
    };
  if (/\b(?:do not|don['’]t|never|not yet|no longer)\b/i.test(q)) return { error: "I’ll leave today’s calendar as it is." };
  const mentionsCare = clinical.test(q);
  if (mentionsCare && (!add || follow)) return { error: ordinary };
  const evening = /\b(?:tonight|this evening|this afternoon)\b/i.test(body);
  const morning = /\bthis morning\b/i.test(body);
  if (morning && evening) return { error: "Did you mean AM or PM? " + example };
  const period = evening ? "p" : morning ? "a" : null;
  body = body
    .replace(/\b(?:on|to|in) (?:my |the |our )?(?:today['’]s )?(?:calendar|schedule)\b/gi, " ")
    .replace(/\b(?:for )?(?:today|tonight|this evening|this afternoon|this morning)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const duration = body.match(/\b(?:(?:for|to|last|by) )?(\d{1,4})[ -]?(minutes?|mins?|hours?|hrs?)\b/i);
  if (verb === "shorten" && !/^to /i.test(duration?.[0] ?? ""))
    return { error: "How long should the activity last? For example, shorten reading to 20 minutes." };
  let minutes = duration ? Number(duration[1]) * (/^h/i.test(duration[2]) ? 60 : 1) : null;
  if (minutes !== null && (minutes < 1 || minutes > 720)) return { error: "Choose a duration between 1 minute and 12 hours." };
  if (duration)
    body = body
      .replace(duration[0], " ")
      .trim()
      .replace(/^(?:an?\s+)?of\s+/i, "");
  const shift =
    minutes &&
    !add &&
    (/\b(?:earlier|forward|ahead)\b/i.test(body)
      ? -minutes
      : /\b(?:later|back|postpone|delay)\b/i.test(body) || verb === "delay"
        ? minutes
        : null);
  if (shift) {
    minutes = null;
    body = body.replace(/\b(?:earlier|later|back|forward|ahead)\b/gi, " ").trim();
  }
  const times = Array.from(body.matchAll(clockPattern));
  const [start, end] = times.map(t => readClock(t, period));
  if (start === null || end === null) return { error: "What time should I use? Please give a valid clock time." };
  if ([start, end].includes("ambiguous")) return { error: "Did you mean AM or PM? " + example };
  if (times.length > 2 || (shift && start)) return { error: example };
  if (end) {
    const between = body.slice(times[0].index + times[0][0].length, times[1].index).trim();
    if (!/^(?:to|until|through|-|–)$/i.test(between)) return { error: example };
    const length = (end === "00:00" ? 1440 : clockMinutes(end)) - clockMinutes(start);
    if (length <= 0 || length > 720 || (minutes && minutes !== length))
      return { error: "Please give one consistent start and end time today." };
    minutes = length;
    body = body.slice(0, times[0].index) + body.slice(times[1].index + times[1][0].length);
  } else if (start) body = body.replace(times[0][0], " ");
  body = body
    .trim()
    .replace(/^(?:at|from|for|to)\s+/i, "")
    .trim();
  const parsed = activityWindow(body);
  if (parsed.error) return parsed;
  const { window } = parsed;
  body = parsed.body;
  // An existing appointment can bound a new, everyday activity. Only the
  // calendar resolves the boundary, and the new activity is the sole draft.
  if (mentionsCare && (!window || clinical.test(body))) return { error: ordinary };
  if (window && shift) return { error: "Which activity on today’s calendar should I use as the reference?" };
  const action = follow ? previous.action : match ? (add ? "add" : "edit") : null;
  const title = follow ? previous.title : match ? cleanTitle(body) : null;
  const auto = Boolean(window || (flexible && !start) || (!match && cue && minutes && !start && !follow));
  if (follow && ((!start && !minutes && !window && !shift) || !/^(?:it|to|at|for|instead|please|,|\s)*$/i.test(body.trim()))) return null;
  if (!start && !auto && !shift && (!minutes || (action === "add" && !follow))) return { error: example };
  if (title && !validTitle(title)) return { error: example };
  return {
    action,
    title,
    start: start ?? (!window && follow ? previous.start : null),
    minutes: minutes ?? (follow ? previous.minutes : null),
    offset: shift || null,
    ...(verb === "shorten" ? { shorten: true } : {}),
    window,
    auto,
    previous: follow ? previous : null,
  };
}

// Match the model's structured arguments to independent evidence. In particular,
// a computed free slot is never trusted as a user-supplied clock time.
export function checkedEvent(input, turn) {
  const e = turn.scheduleRequest;
  if (!e || e.error || e.delay || (e.action && input.action !== e.action && !(e.previous && e.action === "add" && input.action === "edit")))
    return null;
  const title = e.title ?? input.title;
  if (!title || !validTitle(title) || clinical.test(title)) return null;
  if (input.title && titleKey(input.title) !== titleKey(title)) return null;
  if (!e.title && !(" " + titleKey(turn.userText) + " ").includes(" " + titleKey(title) + " ")) return null;
  if (!e.action && /\b(?:move|shift|reschedule|postpone|push|change|shorten|extend)\b/i.test(turn.userText) !== (input.action === "edit"))
    return null;
  if (
    (input.start && input.start !== e.start) ||
    (input.duration_minutes && input.duration_minutes !== (e.minutes ?? (input.action === "add" ? 30 : null))) ||
    (input.offset_minutes != null && input.offset_minutes !== e.offset) ||
    (input.relation && !e.window?.[input.relation]) ||
    (input.anchor && !Object.entries(e.window ?? {}).some(([key, value]) =>
      (!input.relation || key === input.relation) && titleKey(value) === titleKey(input.anchor)))
  )
    return null;
  return { ...e, title, action: e.action ?? input.action };
}
