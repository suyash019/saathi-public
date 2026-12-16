// Deterministic resolution of everyday date and time phrases ("tomorrow afternoon",
// "next Friday", "at 9 instead of 8"). The model never does date arithmetic; this code does.
import { addDays, dayOfWeek, normalizeText } from "../lib/util.js";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY_RE = "(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14 };

const weekdayIndex = (w) => {
  const k = w.toLowerCase().slice(0, 3);
  return WEEKDAYS.findIndex((d) => d.startsWith(k));
};

/**
 * Resolve a date phrase relative to `today` ('YYYY-MM-DD').
 * "next <weekday>" means the first such weekday after today (one week ahead when today is that weekday).
 * @returns {{date:string, phrase:string}|null}
 */
export function resolveDatePhrase(text, today) {
  const t = String(text ?? "").toLowerCase();
  let m;
  if ((m = t.match(/\b(\d{4}-\d{2}-\d{2})\b/))) return { date: m[1], phrase: m[1] };
  if ((m = t.match(/\bday after tomorrow\b/))) return { date: addDays(today, 2), phrase: m[0] };
  if ((m = t.match(/\btomorrow\b/))) return { date: addDays(today, 1), phrase: m[0] };
  if ((m = t.match(/\byesterday\b/))) return { date: addDays(today, -1), phrase: m[0] };
  if ((m = t.match(/\b(today|tonight|this (?:morning|afternoon|evening))\b/))) return { date: today, phrase: m[0] };
  if ((m = t.match(/\bin (\d{1,2}|a|an|one|two|three|four|five|six|seven|ten|fourteen) (day|week)s?\b/))) {
    const n = Number(m[1]) || NUMBER_WORDS[m[1]] || 1;
    return { date: addDays(today, m[2] === "week" ? n * 7 : n), phrase: m[0] };
  }
  if ((m = t.match(new RegExp(`\\b(next|this|on|coming|this coming)?\\s*${WEEKDAY_RE}\\b`)))) {
    const idx = weekdayIndex(m[2]);
    if (idx >= 0) {
      let diff = (idx - dayOfWeek(today) + 7) % 7;
      if (diff === 0 && m[1] !== "this") diff = 7;
      return { date: addDays(today, diff), phrase: m[0].trim() };
    }
  }
  if ((m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/))) {
    const month = MONTHS.indexOf(m[1].slice(0, 3)) + 1;
    const day = Number(m[2]);
    if (month > 0 && day >= 1 && day <= 31) {
      let year = Number(today.slice(0, 4));
      let date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (date < today) date = `${year + 1}${date.slice(4)}`;
      return { date, phrase: m[0] };
    }
  }
  if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})\b/))) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const year = Number(today.slice(0, 4));
      let date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (date < today) date = `${year + 1}${date.slice(4)}`;
      return { date, phrase: m[0] };
    }
  }
  return null;
}

/** Parts of the day with the default start time used when only the part is named. */
export const DAY_PARTS = {
  morning: { start: "08:00", end: "12:00", default: "10:00" },
  noon: { start: "12:00", end: "13:00", default: "12:00" },
  afternoon: { start: "12:00", end: "17:00", default: "14:00" },
  evening: { start: "17:00", end: "21:00", default: "18:00" },
  night: { start: "19:00", end: "22:00", default: "20:00" },
};

export function dayPart(text) {
  const m = String(text ?? "").toLowerCase().match(/\b(morning|noon|midday|afternoon|evening|tonight|night)\b/);
  if (!m) return null;
  const key = m[1] === "midday" ? "noon" : m[1] === "tonight" ? "evening" : m[1];
  return { part: key, ...DAY_PARTS[key] };
}

/**
 * Normalize a clock phrase ("9", "9am", "9:30 pm", "noon") to 'HH:MM'.
 * `hint` picks am/pm when it is not stated: 'am' | 'pm' | 'meal:<name>' | null.
 */
export function normalizeClock(phrase, hint = null) {
  const s = String(phrase ?? "").toLowerCase().trim();
  if (/^(noon|midday)$/.test(s)) return "12:00";
  if (/^midnight$/.test(s)) return "00:00";
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  const ap = m[3]?.[0];
  if (ap === "p" && h < 12) h += 12;
  else if (ap === "a" && h === 12) h = 0;
  else if (!ap && h <= 12) h = inferHour(h, hint);
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function inferHour(h, hint) {
  const meal = typeof hint === "string" && hint.startsWith("meal:") ? hint.slice(5) : null;
  if (hint === "am") return h === 12 ? 0 : h;
  if (hint === "pm") return h === 12 ? 12 : h + 12;
  switch (meal) {
    case "breakfast":
    case "wake":
      return h === 12 ? 12 : h;
    case "lunch":
      return h >= 1 && h <= 5 ? h + 12 : h;
    case "dinner":
    case "bedtime":
    case "evening":
      return h === 12 ? 12 : h < 12 ? h + 12 : h;
    default:
      // Waking-day heuristic: 7-11 morning, 12 noon, 1-6 afternoon/evening.
      return h >= 1 && h <= 6 ? h + 12 : h;
  }
}

/** First clock time in a phrase ("at 3pm", "around 9:30"). */
export function findClock(text, hint = null) {
  const m = String(text ?? "").toLowerCase().match(/\b(?:at|around|by|about|for|to)\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|noon|midday)(?![\d/])/);
  return m ? normalizeClock(m[1], hint) : null;
}

// Read-only calendar questions. Never apply a guessed morning/evening to
// writes. An unqualified hour can match either half of the day.
const spokenHours = "twelve one two three four five six seven eight nine ten eleven".split(" ");
// Only an explicit question about an event's length or finish. The caller
// must resolve a unique activity before rendering the scheduled interval.
export function calendarSpan(phrase) {
  return phrase.match(/^(?:when|what time) (?:does|will) (.+?) (?:end|finish|wrap up)$/)?.[1] ??
    phrase.match(/^(?:when|what time) (.+?) (?:ends|finishes|wraps up)$/)?.[1] ??
    phrase.match(/^(?:when|what time) is (.+?) (?:over|finished)$/)?.[1] ??
    phrase.match(/^how long (?:is (.+?)(?: scheduled for)?|does (.+?) (?:take|last))$/)?.slice(1).find(Boolean) ??
    null;
}

export function calendarQuestion(text, names = []) {
  let q = normalizeText(text)
    .replace(/^(?:(?:hi|hello|hey|saathi|please|can you|could you)[, ]+)+/, "")
    .replace(/^what time is (?:it|that) on (?=(?:the |our |my |his |her )?(?:calendar|agenda|schedule) at )/, "what is on ")
    .replace(/[?!., ]+$/, "").replace(/ please$/, "")
    .replace(/\b([ap])\.m\.?/g, "$1m");
  // Resolve a possessive only for the person whose calendar is open.
  for (const name of names.filter(Boolean)) {
    const owner = normalizeText(name) + "'s ";
    if (q.startsWith(owner) || q.includes(" " + owner)) q = q.replace(owner, "the ");
  }
  const day = q.replace(/\b(?:for |on )?(?:today|tomorrow|yesterday)(?:'s)?\b/g, " ").replace(/\s+/g, " ").trim();
  // Keep the date in the calling frame, so the selected calendar day still works.
  if (/^what (?:have (?:we|i) got|do (?:we|i) have) (?:on|planned|scheduled)$/.test(day) ||
      /^(?:what(?:'s|s| is) (?:on|happening|planned|scheduled)|what (?:have (?:we|i) got|do (?:we|i) have))(?: on| for)? (?:today|tomorrow)$/.test(q))
    return { intent: "schedule", full_day: true };
  if (/^what (?:have (?:we|i) (?:already )?done|(?:is|has been|was) (?:already )?(?:marked )?(?:done|completed))$/.test(day) ||
      /^what(?:'s|s) (?:already )?(?:marked )?(?:done|completed)$/.test(day))
    return { intent: "schedule", full_day: true, show: "completed" };
  if (/^what(?:'s|s| is) (?:still )?(?:left(?: to do)?|remaining|coming up)$/.test(day) ||
      /^what do (?:we|i) (?:still )?have (?:left )?to do$/.test(day))
    return { intent: "schedule", full_day: true, show: "remaining" };
  const rest = day.match(/^what(?:'s|s| is) (?:the plan |on |planned |scheduled )?(?:for )?the rest of (?:the day|(?:this|the) (morning|afternoon|evening))$/);
  if (rest) return { intent: "schedule", full_day: true, show: "remaining", period: dayPart(rest[1]) };
  if (/^(?:(?:what(?:'s|s| is| are)|show(?: me)?|list|give me|walk me through|run me through|what do (?:we|i) have) )?(?:(?:all|every|everything)(?: the)? )?(?:(?:items?|events?|activities|tasks) )?(?:on |in )?(?:(?:the|our|my|his|her|their) )?(?:(?:full|whole|entire) )?(?:docket|calendar|agenda|schedule|itinerary|to-do list|deck)$/.test(day) ||
      /^(?:show me|list|what are) (?:all|every)(?: the)? (?:tasks?|events?|activities|items?)$/.test(day))
    return { intent: "schedule", full_day: true };
  // A summary of the day is the whole agenda: "summarize the schedule for today", "give me an overview
  // of today's plan", "what's the plan for today", "what does the day look like".
  if (/^(?:(?:can i (?:get|have)|i(?:'d| would) like|give me|i want) )?(?:(?:a|an) )?(?:(?:quick|brief|short|full) )?(?:summary|overview|rundown|run-down|breakdown) of(?: the| our| my| his| her| their)?(?: (?:full|whole|entire))?(?: (?:day|schedule|plan|calendar|agenda|itinerary))?$/.test(day) ||
      (/^(?:summari[sz]e|sum up|go over|go through|run through|walk me through|run me through|break down|outline|tell me|what(?:'s|s| is))(?: the| our| my| his| her| their)?(?: (?:full|whole|entire))?(?: (?:day|schedule|plan|calendar|agenda|itinerary))?$/.test(day) &&
        // A bare verb counts only with a day word: "summarize today", not "summarize".
        (/\b(?:day|schedule|plan|calendar|agenda|itinerary)$/.test(day) || /\b(?:today|tomorrow)\b/.test(q)) &&
        !/^(?:tell me|what(?:'s|s| is)|go through|break down)$/.test(day)) ||
      /^(?:what does|how does) (?:the |our |his |her )?(?:day|schedule|plan) look(?: like)?$/.test(day))
    return { intent: "schedule", full_day: true };
  const at = day.match(/^what(?:'s|s| is| are) (?:happening|scheduled|planned|on|on (?:the |our |my |his |her )?(?:calendar|schedule|agenda|docket)) at (?:(?:a )?(quarter (?:to|past|after)|half past) )?([a-z]+|\d{1,2})(?::(\d\d))?(?: o'clock)?\s*(am|pm|tonight|(?:this |in the )(?:morning|afternoon|evening))?$/);
  if (!at) return null;
  const [, fraction, hourText, minutes, period] = at;
  const word = spokenHours.indexOf(hourText);
  const hour = word >= 0 ? word || 12 : hourText === "noon" ? 12 : hourText === "midnight" ? 0 : Number(hourText);
  if (!Number.isInteger(hour)) return null;
  const marker = period ? (/^(?:am|.*morning)$/.test(period) ? "am" : "pm") : null;
  if (hour > 23 || Number(minutes) > 59 || (fraction && minutes) || (marker && (hour < 1 || hour > 12)))
    return { intent: "when", invalid_clock: true };
  const absolute = hourText === "noon" || hour > 12 || hour === 0 || /^0\d/.test(hourText);
  const candidates = marker ? [hour % 12 + (marker === "pm" ? 12 : 0)] : absolute ? [hour] : [hour % 12, hour % 12 + 12];
  const offset = fraction === "quarter to" ? -15 : fraction === "half past" ? 30 : fraction ? 15 : Number(minutes ?? 0);
  const times = candidates.map(h => {
    const total = (h * 60 + offset + 1440) % 1440;
    return [Math.floor(total / 60), total % 60].map(n => String(n).padStart(2, "0")).join(":");
  });
  return { intent: "when", times };
}

export const weekdayName = (date) => WEEKDAYS[dayOfWeek(date)][0].toUpperCase() + WEEKDAYS[dayOfWeek(date)].slice(1);

/** Human label like "Sat 28 Nov 14:00" for a local 'YYYY-MM-DDTHH:MM'. */
export function formatLocal(local) {
  if (!local) return "";
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);
  const mon = MONTHS[Number(date.slice(5, 7)) - 1] ?? "";
  return `${weekdayName(date).slice(0, 3)} ${Number(date.slice(8, 10))} ${mon[0]?.toUpperCase() ?? ""}${mon.slice(1)}${time ? ` ${time}` : ""}`;
}
