// "School" tells us where to look. It does not by itself answer "what did school
// say about allergies?". Keep source, date and subject separate across all surfaces.
import { addDays, normalizeText } from "../lib/util.js";
import { approvedFacts, factLines, relevantFacts } from "./guards.js";
import { questionWords } from "./notes-match.js";

const school = /\b(?:school|teacher|classroom|aide)\b/i;
const sourceWords =
  /\b(?:school|teacher|file|this|these|note|record|document|report|selected|says?|said|wrote|written|mention\w*|according|describe\w*|about|include\w*)s?\b/gi;
const summary =
  /^(?:summari[sz]e|overview|key points|what happened|how was|anything new|update|how did .+ do|what did|what does|what is|whats|what|how|tell me|show me|please|can you|give me|from|the)$/;
// The category can carry the meaning even when a note only lists examples.
// A calming aid or an item eaten today is not evidence of a favourite.
export function preferenceEvidence(text, facts) {
  const q = normalizeText(text);
  if (/\bwhat (?:does|do) .+? (?:enjoy|like|love|prefer) (?:to eat|eating)(?:[?.!]|$| according to)|\bfavou?rite (?:foods?|meals?|snacks?)\b|\b(?:which|what) (?:foods?|meals?|snacks?) (?:does|do)\b.*\b(?:like|love|enjoy|prefer)\b/.test(q) &&
      !/\b(?:not|never|doesn'?t|don'?t|dislike|avoid|today|yesterday|allerg\w*)\b/.test(q))
    return facts.filter(f => f.kind === "preference" && f.category === "food_like");
  const favourite = q.match(/\bfavou?rite ([a-z]+)\b/);
  if (!favourite) return null;
  const item = favourite[1].replace(/s$/, "");
  return facts.filter(f => new RegExp("\\b" + item + "s?\\b").test(normalizeText(f.text)) && /\bfavou?rite\b/i.test(f.text));
}

export function recordSubject(text, name) {
  const raw = normalizeText(text)
    .replace(/\b(lunch|dinner|breakfast|snack)time\b/g, "$1")
    .replace(/\bsaathi\b/g, " ")
    .replace(sourceWords, " ")
    .replace(/[?.!,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const { topic } = questionWords(raw, { names: [name] });
  // When a school question has no more specific subject, the meal is
  // itself the topic. Keep it as timing context for "music at lunch".
  const meal = raw.match(/\b(?:at|during) (?:his |her |their |the )?(lunch|breakfast|snack|dinner)$/);
  if (meal && school.test(text) && topic.every(w => /^(?:notice[ds]?|observe[ds]?|happened)$/.test(w))) return meal[1];
  if (
    !topic.length ||
    summary.test(raw) ||
    topic.every((w) => ["summarize", "summarise", "overview", "key", "points", "summary", "happened", "update", "overall"].includes(w))
  )
    return "";
  return topic.join(" ");
}

export function subjectFacts(text, rows, name, max = 3) {
  const q = recordSubject(text, name);
  if (!q) return [];
  if (/\ballerg\w*/.test(q)) {
    const allergies = rows.filter((f) => f.kind === "allergy" || /\ballerg\w*/i.test(f.text));
    const named = q.replace(/\ballerg\w*|listed|known|food/g, "").trim();
    return named ? relevantFacts(named, allergies, { max, min: 2 }) : allergies.slice(0, max);
  }
  return relevantFacts(q, rows, { max, min: 2, names: [name] });
}

export function deviceClarification(text) {
  if (!/\bipad\b/i.test(text)) return null;
  return {
    answer:
      "I couldn’t verify an iPad rule in the family’s notes. Is this for communication or entertainment? Check with the family before deciding about screen time.",
    citations: [],
  };
}

// A question about a past observation needs the dated report. A school
// summary has no named subject, whereas a question about a specific activity
// or a missing detail must keep that subject.
export function observationFocus(text, names, previous) {
  const subjects = [...names.filter(Boolean).map(normalizeText), "he", "she", "they", "my child", "my son", "my daughter"];
  const q = normalizeText(text).replace(/[?.!]+$/, "").replace(/\btoday\b/g, "").replace(/\s+/g, " ").trim();
  const summary = q.match(/^what (?:was|were|did) (.+?) (?:doing|do) (?:at|in) (?:school|class|the classroom)$/);
  if (summary && subjects.includes(summary[1])) return { intent: "school", confidence: 1, slots: {} };
  const observed = q.match(/^(?:when|what time) (?:did (.+?) (?:get|become|feel|seem|look|start feeling)|(?:was|were) (.+?)) ([a-z]+)(?: at (school|home))?$/);
  if (!observed || !subjects.includes(observed[1] ?? observed[2])) return null;
  const source = observed[4] ?? (previous?.intent === "school" || previous?.slots?.focus === "school" ? "school" : null);
  return { intent: "focused_notes", confidence: 1, slots: { focus: "observed_time", source, subject: observed[3] } };
}

export function noteFocus(text, name) {
  const q = normalizeText(text);
  if (/\byesterday\b/.test(q) && /\b(?:nap|slept|sleep|woke|awake|ate|lunch|tired|swimming|mood|school|teacher|classmates?|classroom|friends?)\b/.test(q)) return "yesterday";
  if (/\b(?:contact|reach|get in touch with|text|call)\b/.test(q) &&
      /\b(?:prefer\w*|best way|rather|how (?:does|would).+want)\b/.test(q) &&
      /\b(?:mom|mum|mother|dad|father)\b/.test(q) && !/\b(?:number|email address)\b/.test(q)) return "reach";
  if (/\b(?:woke|wake|awoke|awake|waking)\b/.test(q) &&
      /\b(?:last night|overnight|during the night|what time|when|how often)\b/.test(q) &&
      !/\b(?:should|usually|tomorrow|future|routine|every|normally)\b/.test(q)) return "waking";
  if (!school.test(q) && !/\b(?:tomorrow|yesterday|last week|usually|should|hours|minutes|when|what time)\b/.test(q)) {
    if (/^(?:what (?:did|does)|did) (?:mom|mum|mother|dad|father) (?:say|write|mention|report|note) about\b/.test(q)) return "parent_note";
    const sleep = q.match(/^(?:how (?:did|well did) (.+?) sleep|how was (.+?) sleep|did (.+?) sleep (?:well|ok|okay)) (?:last night|overnight)[?.!]*$/);
    if (sleep && ["he", "she", "they", "his", "her", "their", normalizeText(name)].includes((sleep[1] || sleep[2] || sleep[3]).replace(/'s$/, ""))) return "sleep";
  }
  if (/^how (?:does|do|will|can) (?:he|she|they) (?:tell|show|signal to|let) (?:me|us|you) (?:know )?(?:yes|no)[?.!]*$/.test(q)) return "choice";
  if (/\b(?:show|signal|indicate|communicate|express|mean|say|tell)\w*\b/.test(q) &&
      /\b(?:yes (?:or|and) no|no (?:or|and) yes)\b/.test(q)) return "choice";
  if (
    /\b(?:how (?:long|much time)|wait|seconds)\b/.test(q) &&
    /\b(?:respond|response|answer|reply)\b/.test(q) &&
    /\b(?:him|her|them|question|talker)\b/.test(q)
  )
    return "response";
  if (
    /\b(?:how (?:do|can|will) (?:i|we) (?:tell|know)|what (?:does|would) it look like)\b/.test(q) &&
    /\b(?:wants?|likes?|agrees?|chooses?|says? yes|interested|keen)\b/.test(q)
  )
    return "choice";
  if (/\b(?:without rushing|rushing (?:him|her|them)|give (?:him|her|them) time to (?:speak|reply|answer))\b/.test(q)) return "response";
  if (
    /\b(?:quiet|easy|easiest|calmer|low.key|wind down|slow down|rest)\b/.test(q) &&
    /\b(?:tired|wiped out|exhausted|worn out|low on energy|sleepy)\b/.test(q)
  )
    return "rest";
  if (school.test(q) && /\b(?:went well|worked well|enjoy\w*|liked|highlight\w*|good day|happy|laughed)\b/.test(q)) return "positive";
  if (
    /\b(?:permission|allowed|may (?:we|he|she)|can (?:we|he|she))\b/.test(q) &&
    /\b(?:cartoons?|movies?|screen time|videos?|youtube|games?)\b/.test(q)
  )
    return "screens";
  if (
    /\b(?:needs? (?:a |some )?(?:rest|break)|signs? of (?:fatigue|tiredness)|getting worn out)\b/.test(q) &&
    /\b(?:tell|know|signs?|notice|recognize|spot|look)\b/.test(q)
  )
    return "tired";
  if (
    school.test(q) &&
    /\b(?:school|teacher)\b.*\b(?:say|said|wrote|mention\w*|report\w*|about)\b|\b(?:what|which|did)\b.*\b(?:school|teacher)\b/.test(q) &&
    !/\b(?:both|together|compare|school and|and school|school bus|after school|before school)\b/.test(q) &&
    recordSubject(q, name)
  )
    return "school";
  return null;
}
export function focusedNotes(c) {
  const focus = c.frame.slots.focus;
  const day = focus === "yesterday" ? addDays(c.now.date, -1) : c.now.date;
  const facts = approvedFacts(c.db, c.patientId, day).filter((f) => f.citations.some((v) => v.verified && v.document_id));
  const daily = facts.filter((f) => f.kind === "today" && (!school.test(c.text) || school.test(f.from ?? "")));
  const lines = [];
  let hits = [],
    lead;
  if (focus === "observed_time") {
    const { subject, source } = c.frame.slots;
    // Keep the observation and its time together. An unrelated time elsewhere
    // in a note does not establish when a different event happened.
    hits = daily.filter(f => (!source || school.test(f.from ?? "") === (source === "school")) &&
      f.text.split(/[.!?;]\s+|,\s+/).some(clause =>
        normalizeText(clause).split(/[^a-z]+/).includes(subject) &&
        /\b(?:\d{1,2}:\d{2}|\d{1,2}\s*[ap]\.?m|noon|midnight)\b/i.test(clause)));
    lead = hits.length ? "From today’s notes" : "I couldn’t verify a time for that in today’s notes.";
  } else if (focus === "reach") {
    const author = /\b(?:mom|mum|mother)\b/i.test(c.text) ? /\b(?:mom|mum|mother)\b/i : /\b(?:dad|father)\b/i;
    hits = daily.filter(f => author.test(f.from ?? "") && /\b(?:text|call|message|email|phone)\b/i.test(f.text));
    lead = hits.length ? "Here’s how they asked to be reached today." : "I don’t see a contact preference from them for today.";
  } else if (focus === "sleep") {
    hits = daily.filter(f => /\b(?:slept|sleep|awake|woke)\b/i.test(f.text) && /\b(?:last night|overnight|[0-9] ?am)\b/i.test(f.text));
    lead = hits.length ? "Here’s what was recorded about last night." : "I couldn’t verify last night’s sleep from today’s notes.";
  } else if (focus === "parent_note") {
    const mom = /\b(?:mom|mum|mother)\b/i.test(c.text);
    const author = mom ? /\b(?:mom|mum|mother)\b/i : /\b(?:dad|father)\b/i;
    const notes = daily.filter(f => author.test(f.from ?? ""));
    const subject = c.text.replace(/^.*?\babout\b\s*/i, "");
    hits = recordSubject(subject, c.name) ? subjectFacts(subject, notes, c.name, 2) : notes;
    lead = hits.length ? "From today’s family note" : "I couldn’t verify that in today’s note from " + (mom ? "Mom" : "Dad") + ".";
  } else if (focus === "choice") {
    hits = facts.filter((f) => f.kind === "preference" && /\b(?:says? yes|thumbs.up|show\w* (?:yes|no)|choices?)\b/i.test(f.text));
    lead = hits.length
      ? "Here’s how to check what " + c.name + " wants."
      : "I can’t tell what they want from the notes. Check with them directly.";
  } else if (focus === "waking") {
    const fromMom = /\b(?:mum|mom|mother)\b/i.test(c.text);
    hits = daily.filter(f => /\b(?:woke|wake|awoke|awake|waking)\b/i.test(f.text) &&
      (!fromMom || /\b(?:mum|mom|mother)\b/i.test(f.from ?? "")));
    lead = hits.length ? "Here’s what was recorded about waking up." : "I couldn’t verify a wake-up time in today’s notes.";
  } else if (focus === "positive") {
    hits = daily.filter((f) => /\b(?:good day|laughed|enjoy\w*|happy|loved|went well)\b/i.test(f.text));
    lead = hits.length ? "Here’s what went well at school." : "I couldn’t verify that in the school note.";
  } else if (focus === "rest") {
    hits = facts.filter((f) => f.kind === "preference" && /\b(?:rest|quiet|break|calm)\b/i.test(f.text));
    hits.sort((a, b) => Number(/\brest\b/i.test(b.text)) - Number(/\brest\b/i.test(a.text)));
    lead = hits.length ? "Here’s what the family suggests for quiet time." : "I don’t see a quiet activity in the family’s notes.";
  } else if (focus === "response") {
    hits = facts.filter(
      (f) => f.kind === "preference" && /\b(?:wait|seconds)\b/i.test(f.text) && /\b(?:answer|respond|reply)\b/i.test(f.text),
    );
    lead = hits.length ? "Here’s how the family suggests waiting for a response." : "I can’t verify a response time in the family’s notes.";
  } else if (focus === "screens") {
    hits = facts.filter((f) => /\b(?:screen time|cartoons?|movies?|watch(?:ing)? (?:videos?|tv)|youtube|video games?)\b/i.test(f.text));
    lead = hits.length ? "Here’s what the family recorded about screens." : "I can’t confirm permission for screen time from these notes.";
    lines.push("Check with the family before deciding.");
  } else if (focus === "tired") {
    hits = facts.filter((f) => f.kind === "preference" && /\b(?:tired|fatigue|worn out)\b/i.test(f.text));
    lead = hits.length ? "Here’s how the family describes tiredness." : "I don’t see documented signs of tiredness. Check with the family.";
  } else {
    hits = subjectFacts(c.text, daily, c.name, 2);
    if (focus === "yesterday") {
      lead = hits.length ? "Yesterday’s notes say" : "I can’t verify that from yesterday’s notes.";
    } else {
      lead = hits.length ? "From today’s school note" : "I couldn’t verify that in today’s school note.";
      if (hits.length && /\bcancel\w*/i.test(c.text) && !hits.some((f) => /\bcancel\w*/i.test(f.text)))
        lead = "I don’t see a cancellation in the school note.";
    }
  }
  const evidence = hits.slice(0, 2);
  lines.unshift(...evidence.map((f) => factLines([f], focus === "yesterday" ? "yesterday" : "today").replace(/^- /, "")));
  return {
    answer: [lead, ...lines].join("\n"),
    brief: { lead, lines, rest: "" },
    citations: evidence.flatMap((f) => f.citations.filter((c) => c.verified)),
  };
}
