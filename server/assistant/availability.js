// Resolve changes against the current care circle. A role or first name can
// refer to multiple people. A question about a ride need not name anyone.
import { normalizeText } from "../lib/util.js";

const tokens = (s) =>
  normalizeText(s)
    .replace(/\bneighbour\b/g, "neighbor")
    .replace(/'s\b/g, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const fullName = (person) =>
  tokens(person.name.split(",")[0])
    .filter((w) => !["dr", "mr", "mrs", "ms"].includes(w))
    .join(" ");
const phrase = (text) => " " + tokens(text).join(" ") + " ";

export function mentionsHelper(person, people) {
  const full = fullName(person);
  const first = full.split(" ")[0];
  const unique = people.filter((p) => fullName(p).split(" ")[0] === first).length === 1;
  return (text) => {
    const q = phrase(text);
    return !!full && (q.includes(" " + full + " ") || (unique && first.length >= 3 && q.includes(" " + first + " ")));
  };
}

const absence =
  /\b(?:cancel(?:s|l?ed|l?ing)?|called (?:it )?off|called out(?: sick)?|called in sick|is sick|is off|unavailable|dropped out|bailed|backed out|pulled out|(?:has|have|had|needs?) to miss|stuck at work|has a (?:schedule |scheduling )?conflict|still coming|can still come|will still come)\b/;
const unable =
  /\b(?:can'?t|cannot|couldn'?t|could not|won'?t(?: be able to)?|isn'?t|is not|not|unable to|can no longer|no longer (?:able to|can))\s+(?:come|coming|make (?:it|the|our|today)|attend|be (?:here|there|coming|available)|do (?:it|the|our|today)|help|available|able to come|cover|drive|pick up|pick \w+ up|give \w+ a (?:ride|lift)|(?:take|bring|walk|accompany|meet|join) (?:us|him|her(?! (?:own |usual |morning |evening )?(?:meds?|medicine|medication|tablets?|pills?|dose|food|time|shower|bath|temperature)\b)|them|\p{L}+ (?:to|for|at)))\b/u;
const disruption =
  /\b(?:lost (?:our|my|the|his|her|their) (?:ride|lift)|(?:ride|lift|transport|trip|visit|outing|pickup|driver) (?:has )?(?:fell|falls|fallen) through|(?:ride|lift|driver) cancel(?:l?ed|s))\b/;
const subjectPronoun = /\b(?:she|he|they)\b[^.?!]{0,28}$/;

function subjects(prefix, people) {
  const q = phrase(prefix);
  const hits = [];
  for (const person of people) {
    const full = fullName(person);
    const first = full.split(" ")[0];
    const role = tokens(person.relationship?.split(/[,(]/)[0]).join(" ");
    for (const alias of [full, first.length >= 3 && first, role]) {
      if (!alias) continue;
      const i = q.lastIndexOf(" " + alias + " ");
      if (i >= 0) hits.push({ person, end: i + alias.length, length: alias.length });
    }
  }
  hits.sort((a, b) => b.end - a.end || b.length - a.length);
  return [...new Set(hits.filter((h) => h.end === hits[0].end && h.length === hits[0].length).map((h) => h.person))];
}

export function availabilityChange(q, people, previous) {
  q = q.replace(/\b(?:doesn'?t|does not) (?:make it|show up|turn up|come)\b/g, "cannot come");
  const disruptionOnly = disruption.test(q);
  const cue = [absence.exec(q), unable.exec(q)].filter(Boolean).sort((a, b) => a.index - b.index)[0];
  if (!cue) return disruptionOnly ? { disruption: true } : null;
  if (/\b(?:sick|off)$/.test(cue[0]) && !subjects(q.slice(0, cue.index), people).length) return null;
  const prefix = q.slice(0, cue.index);
  const clause = prefix.split(/[.?!,]|\b(?:but|while|however)\b/).at(-1);
  const pronoun = subjectPronoun.test(clause);
  // "Jo said Sam is sick" describes Sam. A reporter isn't automatically the
  // unavailable person, and two cancellations need separate decisions.
  const subject = clause.split(/\b(?:said|says|told me|told us|reported|wrote|texted that)\b/).at(-1);
  let matches = subjects(subject, people);
  const parts = subject.split(/\b(?:and|or)\b/);
  if (parts.length > 1 && parts.filter((part) => subjects(part, people).length).length > 1) return { multiple: true };
  const rest = q.slice(cue.index + cue[0].length);
  if (
    /\b(?:and|but|also|too|either)\b/.test(rest) &&
    (absence.test(rest) || unable.test(rest)) &&
    subjects(rest, people).some((p) => !matches.includes(p))
  )
    return { multiple: true };
  if (subject !== clause && !matches.length && !pronoun) return null;
  if (/\b(?:i|we|you)\s*$/.test(subject) && !matches.length && !disruptionOnly) return null;
  if (!matches.length && pronoun) {
    matches = subjects(prefix, people);
    if (!matches.length && previous) matches = people.filter((p) => p.id === previous.id);
  }
  if (!matches.length && !pronoun && !disruptionOnly && !unable.test(q)) return null;
  return { person: matches.length === 1 ? matches[0] : null, disruption: disruptionOnly, ambiguous: matches.length > 1 };
}

// A reply to "who?" must be just the name or role. A new question starts a new turn.
export function helperReply(q, people) {
  const name = phrase(q.replace(/^(?:i meant|it was|it's|our|the) /, ""));
  const [p, ...others] = subjects(name, people);
  if (!p || others.length) return null;
  return [fullName(p), fullName(p).split(" ")[0], p.relationship?.split(/[,(]/)[0]].some((s) => s && phrase(s) === name) ? p : null;
}

// An explicit destination narrows the change to documented trips there. A
// different destination is a reason to check before suggesting a schedule change.
export function tripDestination(text) {
  const to = normalizeText(text).match(
    /\b(?:(?:take|drive|bring|walk|accompany) (?:us|him|her|them|\p{L}+)|(?:ride|lift|trip)) to (?:the )?([^,.?!]+)/u,
  );
  if (!to) return [];
  const place = to[1].split(/\b(?:today|tomorrow|tonight|at|by|for|this|anymore|so|and|but|what|now|instead)\b/)[0];
  return tokens(place).filter((w) => !["a", "the", "an", "our", "his", "her", "their", "usual", "visit", "outing", "trip"].includes(w));
}
export function matchesDestination(words, task) {
  const description = phrase(task.title + " " + (task.description || ""));
  return words.every((word) => description.includes(" " + word + " "));
}
