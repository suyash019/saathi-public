// Read-only questions about a particular occurrence. Resolve the activity before
// a general "who is..." lookup can turn the child's name into a profile request.
import { normalizeText } from "../lib/util.js";
import { matchTasks } from "./frame.js";
import { calendarSpan } from "./dates.js";

const reference = /^(?:it|that|this|the (?:call|appointment|visit|event|activity|outing))$/;
const generic = /^(?:the|his|her|their|my|our|a|an|visit|session|outing|activity|event|trip)$/;

function companionActivity(text, names) {
  const q = text.replace(/\s+,/g, ",").replace(/,?\s+(?:and )?(?:at )?(?:when|what time)(?: is (?:it|that))?$/, "").trim();
  const active = q.match(/^who(?:'s| is| will be)? (?:taking|driving|bringing|walking|accompanying|joining|meeting|going with) (.+?) (?:to|at|for|on|during) (.+)$/) ??
    q.match(/^who (?:will )?(?:takes?|drives?|brings?|walks?|accompanies|accompany|joins?|meets?|goes with) (.+?) (?:to|at|for|on|during) (.+)$/);
  const together = q.match(/^who (?:is|are|will|does|do) (.+?) (?:going|go|heading|going to go|walking|walk|riding|ride) (?:to|on|for) (.+?) with$/) ??
    q.match(/^who (?:is|will be) with (.+?) (?:at|for|on|during) (.+)$/);
  const match = active ?? together;
  if (!match) return null;
  const subjects = [...names.map(normalizeText), "he", "she", "they", "him", "her", "them", "my child", "my son", "my daughter"];
  return subjects.includes(match[1]) ? match[2] : null;
}

export function activityQuestion(text, tasks, names, priorTask, date) {
  const q = text.replace(/\s+/g, " ").trim();
  const companion = companionActivity(q, names);
  const phrase = companion ?? calendarSpan(q);
  if (!phrase) return null;
  const byReference = reference.test(phrase);
  const candidates = tasks.filter(t => t.start_at.startsWith(date + "T") && !["break", "medication"].includes(t.category));
  // Generic activity nouns can qualify a named event, but never identify it
  // on their own. Require every remaining word so travel to an event, for
  // example, is not confused with the event itself.
  const words = phrase.split(/\s+/).filter(w => !generic.test(w));
  const ranked = byReference ? [] : matchTasks(phrase, candidates, { patientNames: names });
  const matches = byReference ? candidates.filter(t => t.id === priorTask?.id &&
    (phrase !== "the call" || /\bcall\b/i.test(t.title))) :
    ranked.filter(t => {
      const title = normalizeText(t.title).split(/[^\p{L}\p{N}']+/u);
      return words.length && words.every(w => title.includes(w.replace(/'s$/, "")) || w === t.category);
    });
  const frame = { intent: "when", confidence: 1, refers_to_previous: byReference, slots: { date } };
  if (matches.length !== 1 || (!companion && !(matches[0].duration_minutes > 0))) {
    if (!companion && !ranked.length && !byReference) return null;
    frame.slots.clarifyActivity = matches.length > 1 ? "multiple" : "missing";
  } else {
    frame.slots.task = matches[0];
    if (companion) frame.slots.companion = true;
    else frame.slots.span = true;
  }
  return frame;
}

// The utterance must refer to the previous activity, not a new named task.
export function preparationReference(text) {
  const q = text.replace(/^(?:and |so |then )+/, "").replace(/ please$/, "");
  const parts = q.split(" for ");
  if (parts.length !== 2 || !reference.test(parts[1])) return null;
  const [request, target] = parts;
  const what = /^what (?:do|should|can|must) (?:i|we) (?:need to )?(?:(?:have|get|set|make)(?: things)? ready|bring|pack|prepare|need|set up)$/;
  const how = /^how (?:do|should|can) (?:i|we) (?:get ready|prepare)$/;
  const anything = /^(?:is there )?anything (?:to|(?:i|we) (?:should|need to)) (?:bring|prepare|pack)$/;
  return [what, how, anything].some(pattern => pattern.test(request)) ? target : null;
}
