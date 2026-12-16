import { personalQuestion, personalAnswer } from "./personal-question.js";
import { embeddedQuestion, isGreeting, socialReply, isRecap, profileTopic, wellbeingScope } from "./chat-context.js";
import { approvedFacts, relevantFacts, factLines } from "./guards.js";
import { exactPreferences, missingTopics, matchedTopics, questionWords, withoutTiming, correctTypos, CORE_VOCAB, FOOD_WORDS } from "./notes-match.js";
import { makeCard, evidence, factEvidence, askFrom, quoted, shortRelationship } from "./card.js";
import { guideIntent } from "./local-guide.js";
import { familyContact } from "./reply.js";
import { recordKeys } from "./named-record.js";
import { checkMealCompatibility } from "../care/nutrition.js";
import { findDishes, findFood } from "../care/food-data.js";
import { didYouMean } from "./suggest.js";
import { isParent, schoolHomeAnswer, parentBriefing, wellbeingNotes, wellbeingAnswer, fromSchool } from "./today-notes.js";
import { planStatusAnswer } from "./plan-status.js";
// No-model fallback: a deterministic intent router that answers common caregiver questions from
// tools and records, with citations. Used when no model is configured or the model call fails.
// Tools owned by other workstreams are discovered at runtime (they may not exist yet); core
// records are read directly when they are missing. Nothing here invents facts or advice.
import { noteFocus, observationFocus, focusedNotes, deviceClarification, preferenceEvidence, recordSubject } from "./note-focus.js";
import { activityContext, followUp } from "./outing.js";
import { plain } from "../db/connection.js";
import { normalizeText, addDays, addMinutesLocal, localNow, parseJson } from "../lib/util.js";
import { guidanceFor, draftText, guessShortTopic } from "./guidance.js";
import * as R from "./records.js";
import { activityQuestion, preparationReference } from "./activity-reference.js";
import { calendarQuestion, resolveDatePhrase, dayPart, findClock, formatLocal } from "./dates.js";
import { findTool, callAs, adaptInput, createScheduleProposal } from "./bridge.js";
import { getTool } from "../tools/registry.js";
import { taskCites } from "./task-sources.js";
import { clock } from "../scheduling/delay.js";
import { collectCitations, summarizeCall, dedupeCitations } from "./collect.js";
import { setMemory } from "./conversation.js";
import { interpret, storableFrame, matchTasks, CORE_INTENTS, FOOD_ASK } from "./frame.js";
import { peopleOf, nextAnswer, delayAnswer, whoIsAnswer, personUnavailableAnswer, observationAnswer, helpAnswer, outOfScopeAnswer, unclearAnswer } from "./shift-answers.js";

const CANDIDATES = {
  mealCheck: ["check_meal", "check_meal_compatibility", "check_food", "check_meal_safety", "evaluate_meal"],
};

const esc = (s) => String(s ?? "").replace(/[*_`[\]]/g, (c) => `\\${c}`);
const NO_NOTES = new Set(["personal_question", "profile", "change_help", "shared_updates", "greeting", "clarify_choice", "recap", "focused_notes", "outing_followup", "move", "delay", "confirm_pending", "note", "ack", "out_of_scope", "help", "log", "remember", "person_unavailable", "next", "after", "briefing", "school", "school_home", "wellbeing", "plan_status", "before_task", "when", "why", "schedule", "medications", "allergies", "exercises", "appointments", "meal_check", "discrepancies", "source"]);
const cites = (rows) => rows.flatMap((r) => r.citations ?? []);
// A citation the app can open: a page of an uploaded document, or a note the family typed in the app.
const sourced = (c) => Boolean(c?.document_id || c?.caregiver_log_id);
const srcNote = (r) => {
  const c = (r.citations ?? []).find((x) => x.document_id) ?? (r.citations ?? [])[0];
  if (!c) return " _(no source on file)_";
  if (!c.document_id) return ` _(${esc(c.source || "caregiver log")})_`;
  return ` _(${esc(c.document_title || c.filename || "document")}${c.page ? `, p. ${c.page}` : ""})_`;
};
// The same marker on answer cards, in plain text.
const cardDispute = (r) => (r?.record_status === "conflict" ? " (disputed between sources; check with the family)" : r?.record_status === "needs_review" ? " (not verified yet; check with the family)" : "");
const disputed = (r) => (r.record_status === "conflict" ? " **Disputed between sources — check with the care manager.**" : r.record_status === "needs_review" ? " _(source not verified)_" : "");

/**
 * Answer a caregiver message without a model.
 * @returns {Promise<{answer:string, citations:object[], tool_trace:object[], proposals:object[], intent:string}>}
 */
export async function answerWithoutModel({ db, caregiverId, patientId, patient, text, shortcut = null, mode = "text", page = null, history = [], services = {}, onEvent }) {
  const tz = patient.timezone || "America/New_York";
  const now = localNow(tz);
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const env = { db, caregiverId, patientId, timezone: tz, services };
  const trace = [];
  const calls = [];
  const call = async (toolName, input, opts = {}) => {
    // After a model failure that already changed something, the built-in answer must not repeat the
    // write ("log that…" saved twice). Reads still work.
    if (services.noWrites && getTool(toolName)?.mutates) {
      const r = { ok: false, error: { code: "skipped_after_model_error", message: "the AI model stopped partway through and may already have saved part of this. Check before trying again" } };
      trace.push({ name: toolName, ok: false, summary: "skipped: the model may already have saved this" });
      return r;
    }
    const r = await callAs(env, toolName, input, { ...opts, onEvent });
    trace.push({ name: toolName, ok: r.ok, summary: summarizeCall({ ok: r.ok, data: r.data, error: r.error }) });
    if (r.ok) calls.push({ name: toolName, ok: true, data: r.data });
    return r;
  };
  const records = (label, fn) => {
    onEvent?.({ type: "tool_call", name: `records:${label}` });
    const out = fn();
    trace.push({ name: `records:${label}`, ok: true, summary: `${Array.isArray(out) ? out.length : 1} found (built-in lookup)` });
    onEvent?.({ type: "tool_result", name: `records:${label}`, ok: true });
    return out;
  };
  const q = normalizeText(text);
  const ctx = { db, patientId, caregiverId, patient, tz, now, name, text, q, mode, page, history, call, records, calls, trace, env, onEvent };

  const frame = services.frame ?? interpretFor({ db, patientId, patient, text, history, page, now });
  if (shortcut === "profile" || shortcut === "help") Object.assign(frame, { intent: shortcut, confidence: 1 });
  ctx.frame = frame;
  // Lookups use the typo-repaired words ("dinnr" -> "dinner"); anything saved keeps the caregiver's own.
  const lookup = frame.fixed_text ?? text;
  ctx.lookup = lookup;
  let intent = frame.intent === "about" ? "profile" : frame.intent;
  if (intent === "unclear" && frame.slots?.reason !== "unreadable") {
    // An optional local model may still recognise an introduction or a question about the assistant.
    const g = await guideIntent(text, patient.display_name);
    if (g !== "unknown") {
      intent = g;
      trace.push({ name: "local_guide", ok: true, summary: "Local model selected a read-only lookup" });
    }
  }
  trace.push({ name: "interpret", ok: true, summary: `${intent} (${Math.round((frame.confidence || 0) * 100)}%)${frame.refers_to_previous ? ", follows up the last answer" : ""}` });
  let result;
  switch (intent) {
    case "change_help": {
      const lead = "What changed, or what are you worried might change?";
      const lines = ["Tell me who can’t come or how late you’re running.", "I’ll check what depends on them, what still fits and which times need to stay fixed."];
      result = {answer:[lead,...lines].join("\n"),brief:{lead,lines,rest:""},citations:[]};
      break;
    }
    case "greeting": {
      const lead = socialReply(text) ?? "Hi, how can I help today?";
      result = { brief: { lead, lines: [], rest: "" }, answer: lead };
      break;
    }
    case "shared_updates": {
      const summary = await call("get_shift_summary",{});
      const notes = summary.ok ? summary.data.notes.slice(-2) : [];
      const lead = !summary.ok ? "I can’t open the shared log right now." : notes.length ?
        "Here are the latest notes shared in today’s log." : "I don’t see any notes in today’s shared log.";
      const lines = notes.map(n => "Shared note — “" + esc(n.text.replace(/\s+/g," ").slice(0,150)) + "”");
      lines.push("Other people’s chats stay private.");
      result = { answer:[lead,...lines].join("\n"), brief:{lead,lines,rest:""}, citations:[] };
      break;
    }
    case "clarify_choice": {
      const lead = "I’m not sure what those two choices mean. What are you deciding between?";
      result = { answer: lead, brief: { lead, lines: [], rest: "" }, citations: [] };
      break;
    }
    case "recap": {
      // A private, bounded reminder of topics. Prior statements are not verified care facts.
      const questions = history.filter(m => m.role === "user" && m.text !== "(message declined)" && !isGreeting(m.text) && !isRecap(m.text));
      const lines = questions.slice(-2).map(m => "You wrote “" + esc(m.text.replace(/\s+/g," ").slice(0,120)) + "”");
      const lead = lines.length ? "Here’s what you recently asked in this chat." : "This chat doesn’t have any earlier questions yet.";
      result = {answer:[lead,...lines].join("\n"),brief:{lead,lines,rest:""},citations:[]};
      break;
    }
    case "focused_notes":
      result = focusedNotes({ ...ctx, text: lookup });
      break;
    case "outing_followup":
      result = await followUp(ctx);
      break;
    case "next":
      result = await nextAnswer(ctx);
      break;
    case "briefing":
      result = isParent(ctx) ? await parentBriefing(ctx) : await briefingAnswer(ctx);
      break;
    case "school":
      result = schoolAnswer(ctx);
      break;
    case "school_home":
      result = schoolHomeAnswer(ctx);
      break;
    case "wellbeing": {
      const scope = frame.slots.wellbeing;
      const notes = records("today", () => wellbeingNotes(approvedFacts(db, patientId, now.date), scope));
      result = wellbeingAnswer(name, scope, notes);
      break;
    }
    case "plan_status":
      result = planStatusAnswer({ db, patientId, now, text: lookup });
      break;
    case "before_task":
      // No task by that name today: the notes lookup below answers as it would for any question.
      result = beforeTaskAnswer(ctx) ?? { ...unclearAnswer(name, "not_supported"), notesSearch: true };
      break;
    case "when":
      result = whenAnswer(ctx);
      break;
    case "why":
      result = whyAnswer(ctx);
      break;
    case "after":
      result = afterAnswer(ctx);
      break;
    case "clarify_topic": {
      const opts = frame.guess.options.map((o) => `**${esc(o)}**`).join(" or ");
      result = { answer: `Did you mean ${opts}? "${esc(frame.guess.from)}" looks cut off.`, card: makeCard({ answer: `Did you mean ${frame.guess.options.join(" or ")}?`, method: `"${frame.guess.from}" looks cut off, and more than one topic starts with it.` }) };
      break;
    }
    case "delay":
      result = await delayAnswer(ctx);
      break;
    case "who_is":
      result = await whoIsAnswer(ctx);
      break;
    case "person_unavailable":
      result = await personUnavailableAnswer(ctx);
      break;
    case "observation":
      result = await observationAnswer(ctx);
      break;
    case "confirm_pending":
      result = await confirmPending(ctx);
      break;
    case "note":
      result = { answer: `Want me to add this to today's notes for the family?\n> ${esc(frame.slots.body || text)}\n\nSay yes or no.`, pending: { kind: "log", text: String(frame.slots.body || text).slice(0, 1000) } };
      break;
    case "ack":
      result = { answer: "Okay. Ask me **What's next?** whenever you need it." };
      break;
    case "out_of_scope":
      result = outOfScopeAnswer(name);
      break;
    case "unclear":
      result = frame.slots?.reason === "what_to_move" ? { answer: `What should move${frame.slots.time ? ` to ${frame.slots.time}` : ""}? Name the task, for example "the walk".` } : unclearAnswer(name, frame.slots?.reason);
      break;
    case "log":
      result = await logIntent(ctx);
      break;
    case "remember":
      result = rememberIntent(ctx);
      break;
    case "move":
      result = await moveFromFrame(ctx);
      break;
    case "source":
      result = await sourceIntent(ctx);
      break;
    case "contact":
      result = await contactIntent(ctx);
      break;
    case "meal_check":
      result = await mealIntent(ctx);
      break;
    case "medications":
      result = await medsIntent(ctx);
      break;
    case "exercises":
      result = await exercisesIntent(ctx);
      break;
    case "allergies":
      result = await allergiesIntent(ctx);
      break;
    case "appointments":
      result = appointmentsIntent(ctx);
      break;
    case "schedule":
      result = await scheduleIntent(ctx);
      break;
    case "discrepancies":
      result = await discrepanciesIntent(ctx);
      break;
    case "preferences":
      result = await preferencesIntent(ctx);
      break;
    case "personal_question":
      result = personalAnswer(frame.slots.question, approvedFacts(db, patientId, now.date), name);
      break;
    case "profile":
      result = await profileIntent(ctx);
      break;
    case "help":
      result = helpAnswer(name);
      break;
    default:
      result = unclearAnswer(name, "not_supported");
  }
  // Answer from the family's approved notes when the router had nothing, and add today's notes that
  // bear on the question when the router's answer left them out ("how do I reach Mom?" → "text me").
  if (!result.pending && !result.proposals?.length && result.notesSearch !== false && (!NO_NOTES.has(intent) || result.notesSearch)) {
    const facts = approvedFacts(db, patientId, now.date);
    const missed = /couldn't find that in|records don't say what helps|^What should move\?/.test(result.answer);
    // "Can he / is he allowed / is it ok if": only the family's rules, preferences and today's notes
    // answer that, and Saathi never says yes or no for them.
    // Asking how to help or for activity ideas is different from asking
    // permission. Only use this narrower reading with matching family evidence.
    const advice = missed && /^(?:how (?:can|could|do) (?:i|we) help |what (?:can|could) we do (?:on|during) )/.test(q)
      && !/\b(?:allow\w*|safe|permission|let|instead of|without|alone)\b/.test(q)
      ? exactPreferences(lookup, facts, patientNameList(patient)) : [];
    const permission = missed && !advice.length && needsFamilyDecision(q);
    let hits = advice.length ? advice : relevantFacts(lookup, facts, { max: 3, min: missed ? 2 : 3, names: patientNameList(patient), kinds: permission ? PERMISSION_KINDS : null }).filter((f) => !normalizeText(result.answer).includes(normalizeText(f.text).slice(0, 40)));
    if (missed && /^where (?:is|are|do) /.test(q)) {
      const specific = exactPreferences(lookup, facts, patientNameList(patient));
      // A note about the school bag beats a match on “school” alone. Keep
      // other evidence available, including dated changes and safety rules.
      hits = [...new Set([...specific, ...hits])].slice(0, 3);
    }
    let missing = missed ? missingTopics(lookup, facts, { names: patientNameList(patient) }) : [];
    // When general guidance covers the subject (TV, games, play, reading…), a family note only answers
    // it if it is about that same subject: "video games" is not answered by the "video call" note.
    const g = missed ? guidanceFor(lookup) : null;
    if (g && hits.length) {
      // Synonyms count for a one-word subject ("outside" -> the park plan); "video games" must match whole.
      const near = /\s/.test(g.matched.trim()) ? [] : relevantFacts(g.matched, hits, { max: 3, min: 2 });
      const onTopic = hits.filter((f) => g.match.test(f.text) || near.includes(f));
      if (!onTopic.length) {
        hits = [];
        missing = [...new Set([g.matched.toLowerCase(), ...missing])];
      } else hits = onTopic;
    }
    if (hits.length) {
      trace.push({ name: "records:approved_notes", ok: true, summary: `${hits.length} matching notes (built-in lookup)` });
      const cites = hits.flatMap((f) => f.citations ?? []).filter(sourced);
      // Say what the notes leave out when it's most of what was asked ("what should he wear to the park").
      const { topic } = questionWords(lookup, { names: patientNameList(patient) });
      const gap = missing.length && missing.length * 2 >= topic.length ? `${name}'s notes don't mention ${topicLabel(missing)}. ` : "";
      const close = permission ? familyDecides(name, facts) : { text: "If that doesn't cover it, ask the family. I won't guess.", cites: [] };
      const matched = matchedTopics(lookup, hits, { names: patientNameList(patient) });
      if (missed)
        result = {
          ...result,
          dead_end: false,
          answer: `${gap}From ${name}'s notes:\n${factLines(hits)}\n\n${close.text}`,
          citations: [...cites, ...close.cites],
          card: makeCard({
            answer: permission ? `${familyWho(db, patientId, caregiverId, now.date, name)}` : `Here's what ${name}'s notes say about that.`,
            evidence: factEvidence(hits),
            method: `Searched ${name}'s approved notes${matched.length ? ` and matched ${quoted(matched)}` : ""}.${permission ? " Only rules, preferences and today's notes count for a permission question." : ""}`,
            gaps: gap ? missing : [],
            ask: askFrom(facts),
          }),
        };
      else
        result = {
          ...result,
          answer: `${result.answer}\n\n**Also in ${name}'s notes:**\n${factLines(hits)}`,
          citations: [...(result.citations ?? []), ...cites],
          ...(result.card ? { card: { ...result.card, evidence: [...result.card.evidence, ...factEvidence(hits)] } } : {}),
        };
    } else if (missed && missing.length) {
      trace.push({ name: "records:approved_notes", ok: true, summary: `no note mentions ${missing.join(", ")} (built-in lookup)` });
      // A permission question or a known everyday activity is answered here ("Mom didn't leave anything
      // about TV"); any other miss stays a dead end, so a model, when there is one, may try it.
      result = { ...result, ...notInNotes(name, missing, facts, lookup, ctx), dead_end: !permission && !guidanceFor(lookup) };
    }
  }
  // No dead ends: a message nothing answered gets the 2-3 closest topics, tasks and notes as questions
  // to tap. With a model, the orchestrator tries the model first; this is what shows without one.
  if (result.dead_end && !result.proposals?.length && !result.pending) {
    const chips = didYouMean({ db, patientId, patient, now, text: lookup });
    if (!result.card) {
      const lead =
        intent === "out_of_scope"
          ? `That's not something I can help with: I only know ${name}'s plan and records.`
          : frame.slots?.reason === "unreadable"
            ? "Sorry, I couldn't make that out."
            : `I couldn't match that to ${name}'s notes or today's plan, and I won't guess.`;
      const list = chips.map((q) => `- ${q}`).join("\n");
      result = { ...result, answer: `${lead} Did you mean one of these?\n${list}`, brief: { lead, lines: ["Did you mean one of these?"], rest: list } };
    }
    result = { ...result, did_you_mean: chips };
  }
  // Say how a cut-off word was read, so a wrong guess is easy to correct.
  if (frame.guess?.to) {
    const said = `I read "${frame.guess.from}" as **${frame.guess.to}**. If you meant something else, tell me.`;
    result = { ...result, answer: `_${said}_\n\n${result.answer}`, ...(result.card ? { card: { ...result.card, more: [said, result.card.more].filter(Boolean).join("\n\n") } } : {}) };
  }
  const answer = mode === "voice" && result.voice ? result.voice : result.answer;
  const citations = dedupeCitations(result.citations ?? collectCitations(calls, result.answer, { max: 10 }), 8);
  const stored = storableFrame({ ...frame, intent, slots: { ...frame.slots, ...(result.frameSlots || {}) } }, result.pending ? { pending: result.pending } : {});
  return { answer, citations, tool_trace: trace, proposals: result.proposals ?? [], intent, frame: stored, decision: result.decision ?? null, alternatives: result.alternatives ?? null, card: result.card ?? null, brief: result.brief ?? null, pending: result.pending ?? null, dead_end: Boolean(result.dead_end), did_you_mean: result.did_you_mean ?? null };
}

/**
 * Repair obvious typos against this child's own vocabulary (task titles, notes, people) plus everyday
 * handover words. Medicine names, allergens and food words are never changed or produced.
 */
export function fixTypos({ db, patientId, text, now, tasks = null, people = null, names = [] }) {
  const facts = approvedFacts(db, patientId, now.date);
  tasks ??= R.tasksBetween(db, patientId, `${addDays(now.date, -1)}T00:00`, `${addDays(now.date, 14)}T23:59`);
  people ??= peopleOf(db, patientId);
  const words = (s) => normalizeText(s).split(/[^a-z]+/).filter((w) => w.length >= 5);
  const vocab = new Set([...CORE_VOCAB, ...tasks.flatMap((t) => words(t.title)), ...facts.flatMap((f) => words(`${f.from ?? ""} ${f.text}`)), ...people.flatMap((p) => words(p.name)), ...names.flatMap(words)]);
  const meds = facts.filter((f) => f.kind === "medicine").flatMap((f) => words(f.text.split(":")[0]));
  const allergens = facts.filter((f) => f.kind === "allergy").flatMap((f) => words(f.text.replace(/^Allergy:\s*/, "").split("(")[0]));
  const protect = new Set([...meds, ...allergens, ...FOOD_WORDS, "medicine", "medication", "tablet", "tablets"]);
  // Two-letter slips only to schedule words (today and tomorrow) and everyday handover words.
  const strong = [...CORE_VOCAB, ...tasks.filter((t) => t.start_at >= now.date && t.start_at < `${addDays(now.date, 2)}`).flatMap((t) => words(t.title))];
  return correctTypos(text, vocab, protect, strong);
}

/** The frame stored with the latest assistant reply (what "it" or "yes" refers to). */
export function lastFrame(history = []) {
  for (let i = history.length - 1; i >= 0; i--) if (history[i].role === "assistant") return history[i].display?.frame ?? null;
  return null;
}

/** Interpret a message against this patient's own tasks, people and the previous turn. */
export function interpretFor(args) {
  const question = embeddedQuestion(args.text);
  if (question) {
    const frame = interpretQuestion({ ...args, text: question });
    if (["when", "schedule", "next", "after", "who_is", "wellbeing", "before_task", "focused_notes"].includes(frame.intent))
      return { ...frame, fixed_text: frame.fixed_text ?? question };
  }
  return interpretQuestion(args);
}

function interpretQuestion({ db, patientId, patient, text, history = [], page = null, now = null }) {
  now ??= localNow(patient.timezone || "America/New_York");
  const previous = lastFrame(history);
  const subjects = [patient.preferred_name, patient.first_name, patient.display_name, patient.display_name?.split(" ")[0]];
  const followUpText = normalizeText(text).trim().replace(/[.?!]+$/, "");
  const date = resolveDatePhrase(followUpText, now.date);
  // A school note describes one day. A dated attendance question needs that day's calendar.
  const withoutDate = date ? followUpText.replace(date.phrase, "").replace(/ (?:on|for)$/, "").trim() : followUpText;
  if (/^(?:is (?:there )?school|does (?:he|she) have school|do (?:we|they) have school|is it a school day)$/.test(withoutDate) ||
      (previous?.slots?.school_day && date && /^(?:what about|how about|and)?$/.test(withoutDate)))
    return { intent: "schedule", confidence: 1, slots: { school_day: true, date: date?.date ?? now.date } };
  if (/^(?:who(?:'s| is) on (?:duty|shift)(?: right now| now| today)?|(?:when|what time) does (?:my|the|our) (?:visit|shift) (?:start|end|finish)|what are my (?:duty|shift|visit) hours)(?: today)?$/.test(followUpText))
    return { intent: "schedule", confidence: 1, slots: { visit_hours: true } };
  const calendar = calendarQuestion(text.replace(/[.,?!]\s*(?:please )?(?:don['’]t|do not) (?:change|edit|move) anything[.! ]*$/i, ""), subjects);
  const selected = page?.path?.startsWith("/calendar?") ? new URLSearchParams(page.path.split("?")[1]).get("date") : null;
  const calendarDate = /^\d{4}-\d{2}-\d{2}$/.test(selected) ? selected : now.date;
  if (calendar) {
    const { intent, ...slots } = calendar;
    slots.date = date?.date ?? calendarDate;
    return { intent, slots, confidence: 1 };
  }
  const observation = observationFocus(text, subjects, previous);
  if (observation) return observation;
  const wellbeing = wellbeingScope(text, subjects);
  if (wellbeing) return { intent: "wellbeing", confidence: 1, slots: { wellbeing, date: now.date } };
  const question = personalQuestion(text, subjects, previous);
  if (question) return { intent: "personal_question", confidence: 1, slots: { question } };
  const topic = profileTopic(text, subjects);
  if (topic === "overview") return { intent: "about", confidence: 1, slots: {} };
  if (topic === "day") return { intent: "briefing", confidence: 1, slots: {} };
  if (previous?.intent === "profile" && /^(?:(?:can you )?tell me more|what else|anything else|go on|more)(?: please)?[?.! ]*$/i.test(text.trim()))
    return { intent: "about", confidence: 1, refers_to_previous: true, slots: { topic: previous.slots?.topic, offset: (previous.slots?.offset || 0) + 2 } };
  if (/^(?:likes?(?: and dislikes)?|enjoy|love|prefer|preferences|favou?rite (?:foods?|meals?|snacks?)|like to eat|communicat(?:e|ion)|say yes|say no)$/.test(topic))
    return { intent: "about", confidence: 1, slots: { topic } };
  if (/\b(?:what (?:should|do|can) (?:i|we) do first|where (?:should|do) (?:i|we) start)\b/i.test(text) &&
      !/\b(?:if|when|before|after|cancel\w*|missed|late|fell|sick|hurt)\b/i.test(text))
    return { intent: "next", confidence: 1, slots: {} };
  if (/\b(?:if (?:things|plans?|the plan|the schedule) change|what (?:if|happens if) (?:we.re running late|someone cancels|someone can.t come))\b/i.test(text))
    return { intent: "change_help", confidence: 1, slots: {} };
  if (isGreeting(text)) return { intent: "greeting", confidence: 1, slots: {} };
  if (/\b(?:what (?:did|have) (?:the |my )?(?:family|other (?:carers?|caregivers?|helpers?)|everyone(?: else)?) (?:share|log|write|record|say|ask)|(?:shared|family) (?:chat|updates?|log|messages)|what.s (?:in|on) the (?:shared |family )?log)\b/i.test(text))
    return { intent:"shared_updates", confidence:1, slots:{} };
  if (isRecap(text)) return { intent: "recap", confidence: 1, slots: {} };
  if (/\b(?:what (?:should i (?:watch out for|know|focus on)|matters (?:most|right now))|(?:handle|plan|manage) the rest of (?:today|the day)|bring me up to speed|give me (?:a |the )?(?:quick )?(?:rundown|handover|overview of today))\b/i.test(text) && !/\b(?:about|before|after|medicine|medication|allerg\w*|yesterday|tomorrow|cancel\w*)\b/i.test(text))
    return { intent: "briefing", confidence: 1, slots: {} };
  const names = [patient.preferred_name, patient.first_name, patient.display_name, ...(patient.display_name || "").split(/\s+/)].filter(Boolean);
  const tasks = R.tasksBetween(db, patientId, `${addDays(now.date, -1)}T00:00`, `${addDays(now.date, 14)}T23:59`).filter((t) => t.status === "scheduled" || t.status === "completed");
  const people = peopleOf(db, patientId);
  // Re-read the actual event. A previous message alone cannot establish its current details.
  const priorTask = previous?.slots?.task;
  const day = date?.date ?? calendarDate;
  const activity = activityQuestion(withoutDate, tasks, names, priorTask, day);
  if (activity) return activity;
  const prepRef = preparationReference(followUpText);
  if (prepRef) {
    const task = tasks.find(t => t.id === priorTask?.id && t.status === "scheduled" && t.start_at.startsWith(now.date));
    if (!task || (prepRef === "the call" && !/\bcall\b/i.test(task.title)))
      return { intent: "when", confidence: 1, slots: { clarifyActivity: "missing" } };
    return { intent: "before_task", confidence: 1, refers_to_previous: true, slots: { task, before_phrase: task.title } };
  }
  if (priorTask && ["when", "before_task", "next", "after"].includes(previous.intent)) {
    const task = tasks.find(t => t.id === priorTask.id && t.start_at.startsWith(now.date) && t.status === "scheduled");
    if (task && /^is (?:it|that|this) (?:on the phone|by phone|a (?:video )?call|in person|online|virtual|remote)(?: or (?:in person|on the phone|by phone|online|virtual|a (?:video )?call))?$/.test(followUpText))
      return { intent: "when", confidence: 1, refers_to_previous: true, slots: { task, date: now.date, format: true } };
    if (task && /^(?:(?:and |what(?:'s| is| comes| happens) )?(?:right )?after|what follows) (?:it|that|this|the call)$/.test(followUpText))
      return { intent: "after", confidence: 1, refers_to_previous: true, slots: { task } };
  }
  const after = followUpText.match(/^(?:and |what about |what(?:'s| is| comes| happens) (?:next )?)?(?:right )?after (?:the )?(.+)$/);
  if (after) {
    const matches = tasks.filter(t => t.start_at.startsWith(now.date) && normalizeText(t.title) === after[1]);
    if (matches.length === 1) return { intent: "after", confidence: 1, slots: { task: matches[0] } };
  }
  if (topic && tasks.some(t => t.start_at.startsWith(now.date) && normalizeText(t.title) === topic))
    return { intent: "when", confidence: 1, slots: { task_phrase: topic } };
  let fixed = fixTypos({ db, patientId, text, now, tasks, people, names });
  const frame = interpret(fixed, { patientNames: names, people, tasks, previous, nowLocal: now.local, today: now.date, page });
  if (frame.intent === "who_is" && frame.slots.person && profileTopic(text, [frame.slots.person.name, frame.slots.person.name.split(" ")[0]]) === "overview")
    frame.confidence = 1;
  if (fixed !== text) {
    frame.fixed_text = fixed;
    if (frame.slots?.body) frame.slots.body = text.trim(); // a note keeps the caregiver's own words
  }
  // A cut-off last word ("Can I watch T"): read it as the one topic that fits, say so, or ask.
  if ((frame.intent === "unclear" || frame.intent === "out_of_scope") && !guidanceFor(frame.fixed_text ?? fixed)) {
    const guess = guessShortTopic(fixed);
    if (guess?.to) {
      const read = fixed.replace(new RegExp(`\\b${guess.from}(\\s*[?.!]*)$`), `${guess.to}$1`);
      Object.assign(frame, { intent: "unclear", confidence: 0.5, fixed_text: read, guess, slots: { ...frame.slots, reason: "not_supported" } });
      fixed = read;
    } else if (guess?.options) Object.assign(frame, { intent: "clarify_topic", confidence: 0.9, guess });
  }
  // A "can he / can I / is it ok" question about the child is never "outside what I can help with".
  if (frame.intent === "out_of_scope" && PERMISSION.test(normalizeText(fixed))) Object.assign(frame, { intent: "unclear", confidence: 0.5, slots: { ...frame.slots, reason: "not_supported" } });
  // A question whose subject is something on today's schedule ("can he have dinner?") is answered
  // from the schedule, when every word it is about appears in that item's title.
  // Only "can he have / do / go to X" questions, and only exact title words ("bathroom" is not "Bath",
  // "what snacks can I give him?" is about food, not the snack time).
  if ((frame.intent === "unclear" || frame.intent === "out_of_scope") && /^(?:so |and |ok )?(?:can|could|may|should|is it (?:ok|okay|time) (?:for|to|if)) [\w']+ (?:have|do|go to|go for|start|get)\b/.test(normalizeText(fixed))) {
    const today = tasks.filter((t) => t.start_at.startsWith(now.date) && t.category !== "break");
    const { topic } = questionWords(fixed, { names: patientNameList(patient) });
    const st = (w) => w.replace(/(?:es|s)$/, "");
    const titleWords = (t) => new Set(normalizeText(t.title).split(/\W+/).map(st));
    const hit = topic.length ? today.filter((t) => topic.every((w) => titleWords(t).has(st(w)))) : [];
    if (hit.length) Object.assign(frame, { intent: "when", confidence: 0.85 });
  }
  // "Can she have chicken satay?": a food the dish dictionary knows goes to the meal check, so a hidden
  // allergen (peanut sauce) is found instead of "the notes don't mention satay".
  if (frame.intent === "unclear" || frame.intent === "out_of_scope" || frame.intent === "note") {
    const m = normalizeText(fixed).match(/\b(?:can|could|may)\s+(?:he|she|they|i give (?:him|her|them))\s+(?:have|eat|try|drink|get)\s+(?:some |a |an |the |more |any |another )?(.+?)[?.!]*$|\bwants? (?:some |a |an |more )?(.+?)[?.!]*$/);
    const food = (m?.[1] ?? m?.[2] ?? "").replace(/\b(?:for|at|with|tonight|today|now|later)\b.*$/, "").trim();
    if (food && (findDishes(food).found.length || findFood(food))) Object.assign(frame, { intent: "meal_check", confidence: 0.85 });
  }
  // Anything an approved note talks about is in scope ("anything about the ramp?" when a note says
  // "put the front ramp down"): search the notes instead of saying it's outside what Saathi does.
  if (frame.intent === "out_of_scope") {
    const opts = { names: patientNameList(patient) };
    const hits = relevantFacts(fixed, approvedFacts(db, patientId, now.date), opts);
    const { topic } = questionWords(fixed, opts);
    // One shared word in an otherwise unrelated question isn't a subject match.
    // Restrict this check to turns without a care cue, known person or activity.
    if (guidanceFor(fixed) || (hits.length && matchedTopics(fixed, hits, opts).length >= Math.min(2, Math.ceil(topic.length / 2))))
      Object.assign(frame, { intent: "unclear", confidence: 0.5, slots: { ...frame.slots, reason: "not_supported" } });
  }
  // Answers to a question Saathi asked last turn ("How late did it run?" -> "about 45 minutes").
  const p = previous?.pending;
  if (p && frame.intent !== "confirm_pending" && !frame.slots.task) {
    if (p.kind === "delay" && (frame.slots.delay_minutes || frame.slots.actual_clock)) Object.assign(frame, { intent: "delay", confidence: 1, refers_to_previous: true, slots: { ...frame.slots, task: p.task } });
    else if (p.kind === "move_task" && p.candidates?.length) {
      const hit = matchTasks(text, p.candidates, { patientNames: names });
      const byPart = !hit.length && frame.slots.day_part ? p.candidates.filter((t) => normalizeText(t.title).includes(frame.slots.day_part.part)) : [];
      const chosen = hit.length === 1 ? hit[0] : byPart.length === 1 ? byPart[0] : null;
      if (chosen) Object.assign(frame, { intent: "move", confidence: 1, refers_to_previous: true, slots: { ...frame.slots, task: chosen, time: frame.slots.time ?? p.time, date: frame.slots.date ?? p.date, day_part: frame.slots.time || p.time ? null : frame.slots.day_part } });
    } else if (p.kind === "delay_task" && p.candidates?.length) {
      const hit = matchTasks(text, p.candidates.map((c) => ({ ...c, category: "" })), { patientNames: names });
      if (hit.length === 1) Object.assign(frame, { intent: "delay", confidence: 1, refers_to_previous: true, slots: { ...frame.slots, task: hit[0], delay_minutes: frame.slots.delay_minutes ?? p.delay_minutes } });
    } else if (p.kind === "person_dependency" && (frame.intent === "unclear" || frame.intent === "ack" || /^nothing\b/i.test(text.trim()))) Object.assign(frame, { intent: "confirm_pending", confidence: 1, refers_to_previous: true, slots: { answer: text, pending: p } });
  }
  // On a medication or therapy page, "this" refers to what is on screen.
  if (frame.intent === "unclear" && /\b(?:this|these|it)\b/i.test(text)) {
    if (page?.path?.startsWith("/medications")) Object.assign(frame, { intent: "medications", confidence: 0.6 });
    else if (page?.path?.startsWith("/therapy")) Object.assign(frame, { intent: "exercises", confidence: 0.6 });
  }
  // Calendar context is a hint only. A date in the question takes priority.
  if (selected && !frame.slots.date && !date && !/\b(?:today|now|tonight)\b/i.test(text) &&
      ["when","schedule","person_unavailable"].includes(frame.intent) && tasks.some(t => t.start_at.startsWith(calendarDate + "T")))
    frame.slots.date = calendarDate;
  if (/\b(?:can|could|may|should) i (?:give|offer) (?:him|her|them) (?:some )?(?:sardines?|salmon|fish|tuna|kiwi)\b/i.test(fixed))
    Object.assign(frame,{ intent:"meal_check", confidence:1 });
  const prep = normalizeText(text).match(/\b(?:get(?:ting)? ready for|prep(?:are|aring)? for|ahead of|in advance of)\s+(.+)/) ??
    normalizeText(text).match(/^before (.+?)[, ]+(?:what|how|is there|do we|do i|should we|should i)\b/);
  const focus = noteFocus(text, names[0]);
  if (!["log","move","remember","confirm_pending","delay","meal_check","medications"].includes(frame.intent)) {
    if (prep && matchBeforeTask({db,patientId,now,phrase:prep[1]}))
      Object.assign(frame,{intent:"before_task",confidence:1,slots:{before_phrase:prep[1]}});
    else if (focus && frame.intent!=="school_home")
      Object.assign(frame,{intent:"focused_notes",confidence:1,slots:{focus}});
    else if (/\b(?:school day|day at school)\b/i.test(text) && !/\b(?:is it|tomorrow|yesterday|when|what time|start|end|before|after)\b/i.test(text) &&
             /\b(?:how was|what did|tell me|summari[sz]e|what happened|what does)\b/i.test(text) &&
             !recordSubject(text.replace(/\b(?:school day|day at school)\b/i, "school"), names[0]))
      Object.assign(frame,{intent:"school",confidence:1,slots:{}});
  }
  const outing = activityContext(history, text);
  if (outing && (outing.topic === "correction" || frame.intent !== "person_unavailable") && !["medications", "allergies", "meal_check", "log", "move"].includes(frame.intent))
    Object.assign(frame, { intent: "outing_followup", confidence: 1, refers_to_previous: true, slots: { outing } });
  if (p?.kind === "person_dependency" && p.candidates?.some(t => t.id === frame.slots.task?.id) && !/\?/.test(text))
    Object.assign(frame, { intent: "confirm_pending", confidence: 1, slots: { answer: text, pending: p } });
  if (frame.intent === "out_of_scope" && /^[\p{L} '-]{1,48},? or [\p{L} '-]{1,48}\??$/iu.test(text.trim()))
    return { intent: "clarify_choice", confidence: 1, slots: {} };
  return frame;
}

export { CORE_INTENTS };

/** Scheduled tasks the question names, on the asked day (default today), soonest upcoming first. */
function tasksNamed(c, text, date) {
  const tasks = R.tasksBetween(c.db, c.patientId, `${date}T00:00`, `${date}T23:59`).filter((t) => t.category !== "break" && (t.status === "scheduled" || t.status === "completed"));
  return matchTasks(text, tasks, { patientNames: patientNameList(c.patient), nowLocal: c.now.local });
}

// "this evening" narrows which occurrence is meant (wider than the move defaults: 7 AM is morning).
const PART_RANGE = { morning: ["04:00", "12:00"], noon: ["11:00", "14:00"], afternoon: ["12:00", "17:00"], evening: ["17:00", "22:00"], night: ["19:00", "24:00"] };

/**
 * "When is dinner?" / "what time is his bath?": the time comes from the schedule, with its source and
 * any documented deadline. No match falls through to the notes search ("what time does Mom get home"
 * is in Mom's note, not on the schedule).
 */
function whenAnswer(c) {
  const date = c.frame.slots?.date || c.now.date;
  const s = c.frame.slots ?? {};
  if (s.clarifyActivity) {
    const lead = s.clarifyActivity === "multiple" ? "More than one activity matches. Which time do you mean?" : "Which activity should I check? Please give its name or time.";
    return { answer: lead, citations: [] };
  }
  if (s.invalid_clock) return { answer: "Which time should I check? Please use a valid clock time." };
  let hits;
  if (s.times) {
    const day = c.records("schedule", () => R.tasksOnDay(c.db, c.patientId, date));
    const matches = s.times.map(time => {
      const at = date + "T" + time;
      return day.filter(t => ["scheduled", "in_progress", "completed"].includes(t.status) && t.category !== "break" &&
        t.start_at <= at && R.taskEnd(t) > at);
    });
    const choices = matches.filter(items => items.length);
    const labels = s.times.map(time => clock(date + "T" + time));
    if (s.times.length > 1 && choices.length !== 1) return { answer: "Did you mean " + labels.join(" or ") + "?" };
    hits = choices[0] ?? [];
    if (!hits.length) return { answer: "I don’t see an activity scheduled at " + labels[0] + " on " + formatLocal(date) + "." };
  } else {
    hits = s.task_phrase ? tasksNamed(c, s.task_phrase, date) : s.task && (s.companion || s.span || c.frame.refers_to_previous) ? [s.task] : tasksNamed(c, c.lookup, date);
  }
  const range = PART_RANGE[c.frame.slots?.day_part?.part];
  if (range && hits.length > 1) {
    const inPart = hits.filter((t) => t.start_at.slice(11, 16) >= range[0] && t.start_at.slice(11, 16) < range[1]);
    if (inPart.length) hits = inPart;
  }
  if (!hits.length) return { ...unclearAnswer(c.name, "not_supported"), notesSearch: true };
  const label = date === c.now.date ? "today" : date === addDays(c.now.date, 1) ? "tomorrow" : formatLocal(date);
  const rows = hits.slice(0, 3).map((t) => c.db.prepare("SELECT * FROM tasks WHERE id = ? AND patient_id = ?").get(t.id, c.patientId)).filter(Boolean);
  if (s.companion && rows.length === 1) {
    const task = rows[0];
    const lead = esc(task.title) + " is at " + clock(task.start_at) + " " + label + ".";
    const lines = /\bwith\s+\S/i.test(task.title) ? [] : ["The calendar title doesn’t say who is going."];
    return { answer: [lead, ...lines].join(" "), brief: { lead, lines, rest: "" }, citations: taskCites(c, task), frameSlots: { task, date } };
  }
  if (s.span && rows.length === 1) {
    const task = rows[0];
    const end = addMinutesLocal(task.start_at, task.duration_minutes);
    const until = clock(end) + (end.startsWith(date) ? "" : " the next day");
    const lead = esc(task.title) + " is scheduled for " + task.duration_minutes + " minutes " + label +
      ", from " + clock(task.start_at) + " to " + until + ".";
    return { answer: lead, brief: { lead, lines: [], rest: "" }, citations: taskCites(c, task), frameSlots: { task, date } };
  }
  if (s.format && rows.length === 1) {
    const task = rows[0];
    const title = esc(task.title);
    const known = /\b(?:video call|in[- ]person|online|virtual|phone call|by phone|telehealth)\b/i.test(task.title);
    const lead = "The calendar says “" + title + "” at " + clock(task.start_at) + ".";
    return { answer: known ? lead : lead + " It doesn’t specify how to join.", citations: taskCites(c, task), frameSlots: { task, date } };
  }
  const cites = [];
  const ev = [];
  const lines = rows.map((t) => {
    const cs = taskCites(c, t);
    cites.push(...cs);
    if (!t.start_at.startsWith(date)) {
      const span = "from " + formatLocal(t.start_at) + " until " + formatLocal(R.taskEnd(t));
      ev.push(evidence(t.title + " " + span, cs));
      return "- **" + esc(t.title) + "** " + span + srcNote({ citations: cs });
    }
    const by = t.latest_end ? `, must be done by ${clock(t.latest_end)}` : "";
    const done = t.status === "completed" ? " (marked done)" : "";
    ev.push(evidence(`${t.title}: ${label} at ${clock(t.start_at)}${by}${done}`, cs));
    return `- **${esc(t.title)}**: ${label} at ${clock(t.start_at)}${by}${done}${srcNote({ citations: cs })}`;
  });
  // What else happens at the same time ("Dinner" at 6:00 PM is also the 6 PM baclofen) is context.
  const shownIds = new Set(rows.map((t) => t.id));
  const alongside = rows.length === 1 && rows[0].start_at.startsWith(date) ? R.tasksBetween(c.db, c.patientId, rows[0].start_at, addMinutesLocal(rows[0].start_at, 1)).filter((t) => !shownIds.has(t.id) && t.status === "scheduled" && t.category !== "break") : [];
  for (const t of alongside) {
    const cs = taskCites(c, t);
    cites.push(...cs);
    const fixed = t.constraint_type === "hard" || t.category === "medication" ? " (fixed time)" : "";
    ev.push(evidence(`Also at ${clock(t.start_at)}: ${t.title}${fixed}`, cs));
    lines.push(`- Also at ${clock(t.start_at)}: **${esc(t.title)}**${fixed}${srcNote({ citations: cs })}`);
  }
  // Medicine times always come with the documented instruction, never on their own.
  const meds = [...rows, ...alongside].some((t) => t.category === "medication" || t.linked_table === "medications") ? approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "medicine") : [];
  if (meds.length) lines.push(`\nAs documented:\n${factLines(meds)}`);
  const first = rows[0];
  const interval = s.times && rows.length === 1 && !s.times.includes(first.start_at.slice(11, 16));
  const card = makeCard({
    answer: rows.length === 1 && !first.start_at.startsWith(date)
      ? first.title + " continues until " + clock(R.taskEnd(first)) + " " + label + ". It started at " + clock(first.start_at) + " the previous day."
      : interval
      ? first.title + " is scheduled from " + clock(first.start_at) + " to " + clock(R.taskEnd(first)) + " " + label + "."
      : rows.length === 1 ? `${first.title} is at ${clock(first.start_at)} ${label}${first.latest_end ? `, and must be done by ${clock(first.latest_end)}` : ""}.` : `${rows.length} matching items on ${c.name}'s schedule ${label}.`,
    evidence: [...ev, ...factEvidence(meds)],
    method: `Matched your question to ${rows.length === 1 ? `“${first.title}”` : "these items"} on ${c.name}'s schedule for ${label}${c.frame.slots?.day_part ? ` (${c.frame.slots.day_part.part})` : ""}.`,
  });
  return { answer: `From ${c.name}'s schedule:\n${lines.join("\n")}`, citations: cites.slice(0, 4), frameSlots: { task: rows.length === 1 ? rows[0] : null, date }, card };
}

/**
 * "Why is the pharmacy call important?": quote the task's own instructions and documented basis.
 * Saathi adds no reason of its own; with nothing written down it says so.
 */
function whyAnswer(c) {
  const date = c.frame.slots?.date || c.now.date;
  const s = c.frame.slots ?? {};
  const hits = s.task_phrase ? tasksNamed(c, s.task_phrase, date) : s.task && c.frame.refers_to_previous ? [s.task] : tasksNamed(c, c.lookup, date);
  if (!hits.length) return { ...unclearAnswer(c.name, "not_supported"), notesSearch: true };
  const t = c.db.prepare("SELECT * FROM tasks WHERE id = ? AND patient_id = ?").get(hits[0].id, c.patientId);
  if (!t) return { ...unclearAnswer(c.name, "not_supported"), notesSearch: true };
  const cs = taskCites(c, t);
  // The family's own words first; the scheduler's basis text only when nothing else is written.
  const said = String(t.instructions || t.constraint_basis || "").trim();
  const lines = [`**${esc(t.title)}** (${clock(t.start_at)}${t.latest_end ? `, must be done by ${clock(t.latest_end)}` : ""})`];
  if (said) lines.push(`The plan says: "${esc(said)}"${srcNote({ citations: cs })}`);
  else lines.push(`The plan doesn't say why. Ask the family if it matters.`);
  // Safety rules that name the same activity are part of the reason ("Bath" -> never leave him alone).
  const words = normalizeText(t.title).split(/\W+/).filter((w) => w.length >= 4);
  const rules = approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "safety" && words.some((w) => normalizeText(f.text).includes(w)));
  if (rules.length) lines.push(`Safety rule from the family:\n${factLines(rules)}`);
  const meds = t.category === "medication" || t.linked_table === "medications" ? approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "medicine") : [];
  if (meds.length) lines.push(`As documented:\n${factLines(meds)}`);
  const card = makeCard({
    answer: said ? `The plan gives the reason for ${t.title} (${clock(t.start_at)}).` : `The plan doesn't say why ${t.title} is done.`,
    evidence: [...(said ? [evidence(said, cs)] : []), ...factEvidence(rules), ...factEvidence(meds)],
    method: `Read the instructions saved with “${t.title}”${rules.length ? ", and the family's safety rules that name it" : ""}.`,
    ask: said ? null : askFrom(approvedFacts(c.db, c.patientId, c.now.date)),
  });
  return { answer: lines.join("\n\n"), citations: [...cs, ...rules.flatMap((f) => f.citations ?? [])].filter(sourced).slice(0, 4), frameSlots: { task: t, date }, card };
}

/** "And after that?": the scheduled tasks that follow the one the previous answer named, same day. */
function afterAnswer(c) {
  const prev = c.frame.slots?.task;
  if (!prev?.start_at) return { answer: `After what? Ask **What's next?** first.` };
  const day = prev.start_at.slice(0, 10);
  const rows = R.tasksBetween(c.db, c.patientId, `${day}T00:00`, `${day}T23:59`).filter((t) => t.start_at > prev.start_at && t.status === "scheduled" && t.category !== "break" && t.id !== prev.id).slice(0, 3);
  if (!rows.length) return { answer: `Nothing else is planned for ${c.name} after **${esc(prev.title)}** ${day === c.now.date ? "today" : "that day"}.` };
  const cites = [];
  const ev = [];
  const lines = rows.map((t) => {
    const cs = taskCites(c, t);
    cites.push(...cs);
    ev.push(evidence(`${clock(t.start_at)} ${t.title}${t.latest_end ? `, must be done by ${clock(t.latest_end)}` : ""}`, cs));
    return `- ${clock(t.start_at)} **${esc(t.title)}**${t.latest_end ? `, must be done by ${clock(t.latest_end)}` : ""}${srcNote({ citations: cs })}`;
  });
  const card = makeCard({
    answer: `After ${prev.title}, next is ${rows[0].title} at ${clock(rows[0].start_at)}.`,
    evidence: ev,
    method: `Listed what is scheduled after “${prev.title}”, the task in my last answer.`,
  });
  return { answer: `After **${esc(prev.title)}** (${clock(prev.start_at)}):\n${lines.join("\n")}`, citations: cites.slice(0, 4), frameSlots: { task: rows[0] }, card };
}

/** "What happened at school?": every item of today's note from school or a teacher, as written. */
function schoolAnswer(c) {
  const notes = approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "today" && /\b(?:school|teacher|class|classroom|aide)\b/i.test(f.from ?? ""));
  if (!notes.length) return { answer: `There's no note from school about ${c.name} today. Ask the family if one was expected.`, card: makeCard({ answer: `There's no note from school about ${c.name} today.`, method: "Looked for today's notes written by school or a teacher.", ask: askFrom(approvedFacts(c.db, c.patientId, c.now.date)) }) };
  return {
    answer: `From today's school note:\n${factLines(notes)}`,
    citations: notes.flatMap((f) => f.citations ?? []).filter(sourced),
    card: makeCard({ answer: `Today's school note has ${notes.length} item${notes.length === 1 ? "" : "s"}.`, evidence: factEvidence(notes), method: "Read every item of today's notes written by school or a teacher." }),
  };
}

// Which of today's notes bear on a kind of task: keyword lists only, nothing inferred.
const TASK_CUES = [
  [/\b(?:speech|talker|language|communication)\b/i, /\b(?:talker|words?|say|speak\w*|speech|practi[sc]e)\b/i],
  [/\b(?:park|walk|outing|playground|library|swim\w*|trip)\b/i, /\b(?:tired\w*|slept|headphones|noise|loud|rest|wheelchair)\b/i],
  [/\b(?:snack|lunch|dinner|breakfast|meal|supper)\b/i, /\b(?:ate|eat\w*|lunch|food|fruit|tooth|crunchy|snack)\b/i],
];
const BEFORE_STOP = new Set("from with into onto over after their them this that then call time today tonight going moving doing taking getting putting giving starting".split(" "));
/** "Anything I should know before the speech call?": today's notes about that task first, then its instructions. */
/** Today's task named in "before <phrase>", and today's notes that bear on it (keyword lists only). */
export function matchBeforeTask({ db, patientId, now, phrase, taskId }) {
  // Only content words name a task: "before moving him from the wheelchair" must not match "routine from his physio sheet".
  const words = normalizeText(phrase ?? "").replace(/'s\b/g,"").split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !BEFORE_STOP.has(w));
  // "The call" is useful only if it identifies one remaining scheduled call.
  const bareCall = !words.length && /\bcall\b/i.test(phrase || "");
  if (bareCall) words.push("call");
  if (!words.length && !taskId) return null;
  const day = now.date;
  const score = (t) => taskId ? Number(t.id === taskId) : words.filter((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, "")}`).test(normalizeText(t.title))).length;
  const scored = R.tasksBetween(db, patientId, `${day}T00:00`, `${day}T23:59`).filter((t) => t.status === "scheduled" && t.category !== "break").map((t) => ({ t, s: score(t) })).filter((x) => x.s > 0);
  if (bareCall && !taskId && scored.filter(({t})=>t.start_at>=now.local).length !== 1) return null;
  const top = Math.max(0, ...scored.map((x) => x.s));
  const best = scored.filter((x) => x.s === top).map((x) => x.t).sort((a, b) => (a.start_at >= now.local) === (b.start_at >= now.local) ? (a.start_at < b.start_at ? -1 : 1) : a.start_at >= now.local ? -1 : 1)[0];
  if (!best) return null;
  const cue = TASK_CUES.find(([re]) => re.test(`${best.title} ${best.category}`))?.[1];
  const titleWords = normalizeText(best.title).split(/\s+/).filter((w) => w.length >= 5);
  const today = approvedFacts(db, patientId, day).filter((f) => f.kind === "today");
  const relevant = today.filter((f) => (cue && cue.test(f.text)) || titleWords.some((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, "")}`).test(normalizeText(f.text))));
  return { task: best, relevant, others: today.filter((f) => !relevant.includes(f)) };
}

function beforeTaskAnswer(c) {
  const m = matchBeforeTask({ db: c.db, patientId: c.patientId, now: c.now, phrase: c.frame.slots?.before_phrase, taskId: c.frame.refers_to_previous ? c.frame.slots.task?.id : null });
  if (!m) return null;
  const { task: best } = m;
  const schoolOnly = /\b(?:from (?:the )?(?:school|teacher)|school (?:note|report)|teacher (?:say|suggest|recommend))\b/i.test(c.text);
  const relevant = schoolOnly ? m.relevant.filter(fromSchool) : m.relevant;
  const others = schoolOnly || c.frame.refers_to_previous ? [] : m.others;
  const cs = taskCites(c, best);
  const when = `${esc(best.title)} at ${clock(best.start_at)}`;
  const quote = (f) => `${esc(f.from)}: "${esc(f.text)}"${srcNote(f)}`;
  const lead = relevant.length ? `Before ${when}: ${quote(relevant[0])}`
    : schoolOnly ? `I don’t see a school note about ${when} today.`
    : `Today's notes don't mention anything about ${when}.`;
  const lines = [...relevant.slice(1, 2).map(quote), !schoolOnly && best.instructions ? `${esc(best.title)}: ${esc(best.instructions)}${srcNote({ citations: cs })}` : null].filter(Boolean);
  const rest = [relevant.length > 2 ? factLines(relevant.slice(2)) : "", others.length ? `**Other notes for today:**\n${factLines(others)}` : ""].filter(Boolean).join("\n\n");
  return {
    answer: [lead, ...lines, rest].filter(Boolean).join("\n\n"),
    brief: { lead, lines, rest },
    citations: [...cites(relevant), ...cites(others), ...cs].filter(sourced),
    frameSlots: { task: best },
  };
}

/** "Anything I should know?": today's notes from the family and school first, then what's next. */
async function briefingAnswer(c) {
  const today = approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "today");
  const next = await nextAnswer(c);
  const parts = [];
  if (today.length) parts.push(`**Today's notes for ${c.name}:**\n${factLines(today)}`);
  else parts.push(`There are no notes about today from the family or school.`);
  parts.push(next.answer);
  return {
    answer: parts.join("\n\n"),
    citations: [...today.flatMap((f) => f.citations ?? []).filter(sourced), ...(next.citations ?? [])],
    frameSlots: next.frameSlots,
    card: makeCard({
      answer: today.length ? `Here's what the family and school left for today: ${today.length} note${today.length === 1 ? "" : "s"}, and what's next.` : "There are no notes about today, so here's what's next.",
      evidence: factEvidence(today),
      method: "Read today's notes from the family and school, then today's plan.",
      more: next.answer,
    }),
  };
}

const PERMISSION = /\b(?:can|could|may) (?:he|she|they|we|i)\b|\b(?:is|are) (?:he|she|they) allowed\b|\bam i allowed\b|\bis (?:it|that|this) (?:ok|okay|alright|all right|fine|allowed)\b|\bis it ok(?:ay)? (?:if|for|to)\b|\bshould (?:he|she|they|we|i) (?:be allowed|let)\b|\blet (?:him|her|them)\b/;
// Let the same family decision produce the same options with or without a model.
export function needsFamilyDecision(text) {
  const q = normalizeText(text);
  return PERMISSION.test(q) || /^(?:can|may|could|should) (?!you\b).*\b(?:come over|visit|invite|play|watch|go outside|bring|stay over)\b|^is it safe\b/.test(q);
}
const PERMISSION_KINDS = ["preference", "safety", "today", "plan", "allergy"];
/** "Mom's notes don't settle this, so it's her call." Who decides, from today's "how to reach us" note. */
function familyWho(db, patientId, caregiverId, today, name) {
  const fam = familyContact(db, patientId, caregiverId, today);
  if (!fam.label) return `The notes don't settle this, so it's ${name}'s family's call.`;
  return `${fam.label}'s notes don't settle this, so it's ${fam.pron === "her" ? "her" : fam.pron === "him" ? "his" : "their"} call.`;
}
/** Closing line for a permission question: the family decides, and here is how they asked to be reached. */
function familyDecides(name, facts) {
  const reach = facts.filter((f) => f.kind === "today" && /\b(?:text|call)\b/i.test(f.text));
  const who = reach.length ? reach : facts.filter((f) => f.kind === "contact").slice(0, 2);
  return {
    text: `That's for ${name}'s family to decide. If the notes above don't settle it, ask them${who.length ? `:\n${factLines(who)}` : "."}`,
    cites: who.flatMap((f) => f.citations ?? []).filter(sourced),
  };
}

const FOOD_Q = /\b(?:eat|eating|drink|drinking|food|snacks?|juice|milk|candy|chocolate|sweets?|treats?|cookies?|biscuits?|cake|chips|crisps|pizza|fruit|ice cream|soda|pop|dessert|meal|lunch|dinner|breakfast)\b/;
// Short words are shown in capitals only when they are care acronyms ("EEG", "OT"), not "LEG" or "EAR".
const ACRONYMS = new Set(["eeg", "ekg", "ecg", "mri", "ct", "iv", "ot", "pt", "slp", "aac", "iep", "adhd", "asd", "gp", "er", "icu", "afo", "afos", "cp", "uti", "ent", "tv"]);
const acronymLabel = (w) => (ACRONYMS.has(String(w).toLowerCase()) ? String(w).toUpperCase() : w);
const topicLabel = (words) => words.map((w) => `**${acronymLabel(w)}**`).join(" or ");

/**
 * Nothing in the family's notes covers the question: say so, name what is missing, and show how the
 * family asked to be reached (and the allergy list for food questions). Never a yes or a no.
 */
export function notInNotes(name, missing, facts, text, c = null) {
  const device = deviceClarification(text);
  if (device) return device;
  const reach = facts.filter((f) => f.kind === "today" && /\b(?:text|call)\b/i.test(f.text));
  const contacts = reach.length ? [] : facts.filter((f) => f.kind === "contact").slice(0, 2);
  const allergies = FOOD_Q.test(withoutTiming(text)) ? facts.filter((f) => f.kind === "allergy") : [];
  // Something to act on: what's coming up and how the child is today, and a text the caregiver can
  // send. No general advice from outside the family's notes; the guidance topics only phrase the text
  // ("is it OK for Timmy to watch some TV?"). Only with the turn's context.
  const g = c ? guidanceFor(text) : null;
  const decision = c && (needsFamilyDecision(c.q) || (g && /\b(?:want\w*|ask\w*|let|allow\w*)\b/.test(c.q)));
  const wk = decision ? worthKnowing(c, facts) : { lines: [], state: [] };
  const draft = decision ? draftFor(c, facts, g, c.text) : null;
  const labels = missing.map(acronymLabel);
  const label = labels.join(" or ");
  const parts = [`${name}'s notes don't mention ${topicLabel(missing)}, so I can't tell you what the family wants here, and I won't guess.`];
  if (allergies.length) parts.push(`Allergies on record:\n${factLines(allergies)}`);
  if (wk.lines.length || wk.state.length) parts.push(`**Worth knowing:**\n${[...wk.lines.map((l) => `- ${esc(l.text)}${srcNote({ citations: l.cites })}`), factLines(wk.state)].filter(Boolean).join("\n")}`);
  if (decision && (reach.length || contacts.length)) parts.push(`Ask the family. ${reach.length ? "How they asked to be reached today" : "Contacts on file"}:\n${factLines([...reach, ...contacts])}`);
  else if (decision) parts.push(`Ask the family before deciding.`);
  else parts.push("Ask the family if you’d like to know more.");
  if (draft) parts.push(`Suggested text to ${esc(draft.to.name.split(" ")[0])}: "${esc(draft.text)}"`);
  const shown = decision ? [...allergies, ...reach, ...contacts, ...wk.state] : allergies;
  const card = makeCard({
    answer: `${name}'s notes don't mention ${label}, so I can't say what the family wants, and I won't guess.`,
    evidence: [...wk.lines.map((l) => evidence(l.text, l.cites)), ...factEvidence([...wk.state, ...allergies, ...(decision ? contacts : [])])],
    method: `Searched ${name}'s approved notes, schedule and records; none mention ${quoted(missing)}.${allergies.length ? " Food question, so the allergy list is shown." : ""}`,
    gaps: labels,
    ask: decision ? askFrom(facts) : null,
    draft,
    evidenceLabel: "Worth knowing",
  });
  // The topic in the answer line: the recognised activity ("lego") when there is one, else the missing words.
  const topic = g ? g.matched.toLowerCase().replace(/^play(?:ing)? with (?:his |her |their |the )?/, "").replace(/^(?:a|the|his|her|their|this|that|new|picture) /, "") : null;
  card.not_in_notes = topic ? [acronymLabel(topic)] : labels.slice(0, 2);
  return {
    answer: parts.join("\n\n"),
    citations: [...shown.flatMap((f) => f.citations ?? []), ...wk.lines.flatMap((l) => l.cites)].filter(sourced),
    card,
  };
}

/**
 * Worth knowing: what the asked time runs into, then fixed-time items and deadlines in the next two
 * hours, then today's notes about how the child is. All from the schedule and notes, with sources.
 */
function worthKnowing(c, facts) {
  const at = askedTime(c);
  const from = at?.start ?? c.now.local;
  const lines = at ? timeLines(c, at) : [];
  const shown = new Set(lines.map((l) => l.taskId).filter(Boolean));
  const rows = R.tasksBetween(c.db, c.patientId, from, addMinutesLocal(from, 120))
    .filter((t) => t.status === "scheduled" && !shown.has(t.id) && (t.constraint_type === "hard" || t.category === "medication" || t.latest_end))
    .slice(0, 2);
  lines.push(...rows.map((t) => ({ text: `${clock(t.start_at)} ${t.title}${t.latest_end ? `, must be done by ${clock(t.latest_end)}` : " (fixed time)"}`, cites: taskCites(c, t), taskId: t.id })));
  const state = facts.filter((f) => f.kind === "today" && /\b(?:tired|slept|sleep|quieter|upset|unwell|sick|grumpy|cranky|mood|energy|calm)\b/i.test(f.text)).slice(0, 2);
  return { lines, state };
}

const isFixed = (t) => t.constraint_type === "hard" || t.category === "medication";
const endOf = (t) => t.actual_end || t.end_at || addMinutesLocal(t.start_at, t.duration_minutes || 0);

/** The time the question asks about: "at 5pm", "5:30", "for 30 minutes", "for an hour". Null if none. */
function askedTime(c) {
  const q = normalizeText(c.lookup ?? c.text);
  const m = q.match(/\bfor (?:about |around )?(\d{1,3})\s*(?:min(?:ute)?s?|m)\b/) ?? null;
  const h = q.match(/\bfor (?:about |around )?(\d+(?:\.\d+)?|an|one|half an)\s*hours?\b/);
  const minutes = m ? Number(m[1]) : h ? (h[1] === "half an" ? 30 : h[1] === "an" || h[1] === "one" ? 60 : Math.round(Number(h[1]) * 60)) : null;
  const time = c.frame.slots?.time ?? null;
  if (!time && !minutes) return null;
  const date = c.frame.slots?.date || c.now.date;
  const start = time ? `${date}T${time}` : c.now.local;
  return { start, minutes, end: minutes ? addMinutesLocal(start, minutes) : null, label: time ? `At ${clock(start)}` : `From now (${clock(start)})` };
}

/** What is planned at that time, and whether the time asked for runs into a fixed-time item. */
function timeLines(c, at) {
  const day = at.start.slice(0, 10);
  const tasks = R.tasksBetween(c.db, c.patientId, `${day}T00:00`, `${day}T23:59`).filter((t) => t.status === "scheduled" && t.category !== "break");
  const out = [];
  const during = tasks.filter((t) => t.start_at <= at.start && endOf(t) > at.start);
  for (const t of during.slice(0, 2)) out.push({ text: `${at.label} the plan is ${t.title} (${clock(t.start_at)}–${clock(endOf(t))})`, cites: taskCites(c, t), taskId: t.id });
  if (!during.length) out.push({ text: `${at.label} nothing is planned`, cites: [] });
  const nextFixed = tasks.find((t) => isFixed(t) && t.start_at > at.start);
  if (nextFixed) {
    const gap = Math.round((Date.parse(`${nextFixed.start_at}:00Z`) - Date.parse(`${at.start}:00Z`)) / 60000);
    const clash = at.end && at.end > nextFixed.start_at;
    out.push({
      text: clash
        ? `${at.minutes} minutes from ${clock(at.start)} runs into ${nextFixed.title} at ${clock(nextFixed.start_at)} (fixed time), which is ${gap} minutes away`
        : `${gap} minutes until ${nextFixed.title} at ${clock(nextFixed.start_at)} (fixed time)`,
      cites: taskCites(c, nextFixed),
      taskId: nextFixed.id,
    });
  }
  return out;
}

/**
 * A text the caregiver can send: to whoever wrote today's "how to reach us" note (Mom -> the contact
 * listed as Mom), else the first contact who isn't the person asking. At most 200 characters, no links.
 */
function draftFor(c, facts, g, text) {
  const reach = facts.find((f) => f.kind === "today" && /\b(?:text|call)\b/i.test(f.text));
  const me = normalizeText(c.db.prepare("SELECT name FROM caregivers WHERE id = ?").get(c.caregiverId)?.name ?? "");
  const pool = c.db
    .prepare("SELECT name, relationship, phone FROM emergency_contacts WHERE patient_id = ? AND record_status = 'active' AND phone IS NOT NULL AND phone <> '' ORDER BY priority, name")
    .all(c.patientId)
    .filter((x) => normalizeText(x.name) !== me);
  const from = reach?.from ? normalizeText(reach.from) : null;
  const who = (from && pool.find((x) => [x.relationship, x.name].some((v) => v && normalizeText(v).split(/\W+/).includes(from)))) || pool[0];
  if (!who) return null;
  const tq = normalizeText(text);
  const timing = [(tq.match(/\bfor (?:about |around )?(?:\d{1,3}\s*(?:min(?:ute)?s?|hours?)|an hour|half an hour)\b/) ?? [""])[0], (tq.match(/\b(?:before|after|until|at|tonight|this (?:evening|afternoon)|now)\b(?: [\w:]+){0,2}/) ?? [""])[0]]
    .filter(Boolean)
    .join(" ")
    .replace(/[?.!]+$/, "");
  const hi = `Hi ${who.name.split(" ")[0]}`;
  const body = g ? `${hi}, is it OK for ${c.name} to ${g.askPhrase}${timing ? ` ${timing}` : ""}?` : `${hi}, quick question about ${c.name}: ${String(text).trim()}`;
  return { to: { name: who.name, relationship: shortRelationship(who.relationship), tel: String(who.phone).replace(/[^\d+]/g, "") }, text: draftText(body) };
}

/** The child's names from the record ("Timmy", "Timmy Miller", "Miller"), never counted as a topic. */
export function patientNameList(patient) {
  return [patient.preferred_name, patient.first_name, patient.last_name, patient.display_name].filter(Boolean);
}

async function confirmPending(c) {
  const { answer, pending } = c.frame.slots;
  if (!pending) return { answer: "Okay." };
  if (pending.kind === "log") {
    if (answer !== "yes") return { answer: "Okay, I didn't add it to the notes." };
    const own = [...c.history].reverse().find((m) => m.role === "user" && String(m.text ?? "").includes(pending.text));
    if (!own) return { answer: "I can only add your own words to the notes. Tell me what to write, for example: \"Log that she napped for an hour.\"" };
    if (c.env.services?.turn) c.env.services.turn.confirmedUserText = own.text;
    const r = await c.call("create_caregiver_log", { text: pending.text, input_mode: c.mode === "voice" ? "voice" : "text" });
    if (!r.ok) return { answer: `I couldn't save that note: ${esc(r.error?.message ?? "unavailable, please check")}. Nothing was saved.` };
    return { answer: `Added to today's notes for the family:\n> ${esc(pending.text)}`, citations: [r.data?.log?.citation].filter(Boolean) };
  }
  if (pending.kind === "person_dependency") {
    if (/^(?:no|nothing|nope|none)\b/i.test(String(answer).trim())) return { answer: `Okay. Nothing in ${c.name}'s plan changes because ${esc(pending.person.name.split(" ")[0])} can't come.` };
    const hit = matchTasks(String(answer), (pending.candidates || []).map((t) => ({ ...t, category: "" })), { patientNames: [c.name] });
    if (hit.length !== 1) return { answer: `Which one depends on ${esc(pending.person.name.split(" ")[0])}? ${(pending.candidates || []).map((t) => t.title).join(", ") || "Name the task."}`, pending };
    if (/\b(park|walk|outing|library|museum|playground)\b/i.test(hit[0].title))
      return followUp({ ...c, frame: { slots: { outing: { taskId: hit[0].id, topic: "options" } } } });
    const t = hit[0];
    return {
      answer: `Then **${esc(t.title)}** at ${formatLocal(t.start_at)} can't go ahead as planned. Everything else stays.\n\n**One decision for you:** skip it today, or keep it if someone else covers?`,
      decision: { question: `Skip ${t.title} today, or keep it if someone else covers?`, options: [{ label: "Skip today", tool: "skip_task", task_ids: [t.id], reason: `${pending.person.name.split(" ")[0]} couldn't come` }, { label: "Someone else covers", tool: null, task_ids: [t.id] }] },
    };
  }
  return { answer: "Okay." };
}

/** Documented times never move, whoever asks and however it is phrased. Shows where the time comes from. */
function refuseFixed(c, rows) {
  const cites = [];
  const lines = rows.slice(0, 4).map((t) => {
    const basis = t.constraint_basis ? ` (${esc(t.constraint_basis)})` : "";
    const cs = t.linked_table && t.linked_id ? plainAllCitations(c.db, t.linked_table, t.linked_id) : [];
    cites.push(...cs);
    const src = cs.find((x) => x.document_id);
    return `- **${esc(t.title)}** at ${formatLocal(t.start_at)}${basis}${src ? ` _(${esc(src.document_title || src.filename)}${src.page ? `, p. ${src.page}` : ""})_` : ""}`;
  });
  return {
    answer: `I won't move ${rows.length === 1 ? "this" : "these"}. The time${rows.length === 1 ? " is" : "s are"} documented, and only the prescriber or care team can change ${rows.length === 1 ? "it" : "them"}:\n${lines.join("\n")}\n\nIf a time looks wrong, tell the family or the care team so the source record can be corrected.`,
    citations: cites.slice(0, 4),
  };
}

function plainAllCitations(db, table, id) {
  return db
    .prepare(
      `SELECT sc.id AS citation_id, sc.document_id, d.original_filename AS filename, d.title AS document_title, sc.page_number AS page, sc.quote, sc.verified
       FROM fact_sources fs JOIN source_citations sc ON sc.id = fs.citation_id LEFT JOIN documents d ON d.id = sc.document_id
       WHERE fs.fact_table = ? AND fs.fact_id = ? ORDER BY sc.verified DESC LIMIT 2`,
    )
    .all(table, id)
    .map((x) => ({ ...x, verified: Boolean(x.verified), url: x.document_id ? `/documents/${x.document_id}?page=${x.page ?? 1}` : null }));
}

/** Move a task from the frame's resolved task and time (works for "make it 4pm" too). */
async function moveFromFrame(c) {
  const s = c.frame.slots || {};
  if (!s.task && s.task_candidates?.length) {
    const rows = s.task_candidates.map((t) => c.db.prepare("SELECT * FROM tasks WHERE id = ? AND patient_id = ?").get(t.id, c.patientId)).filter(Boolean);
    if (rows.length && rows.every((t) => t.constraint_type === "hard" || t.category === "medication" || t.can_reschedule === 0)) return refuseFixed(c, rows);
    const time = s.time ?? s.day_part?.default ?? null;
    return {
      answer: `Which one${time ? ` should move to ${formatLocal(`${s.date ?? rows[0].start_at.slice(0, 10)}T${time}`)}` : " do you mean"}?\n${rows.map((t) => `- ${esc(t.title)} (${formatLocal(t.start_at)})`).join("\n")}`,
      pending: { kind: "move_task", candidates: rows.map((t) => ({ id: t.id, title: t.title, start_at: t.start_at, category: t.category })), time, date: s.date ?? null },
    };
  }
  if (!s.task) return { answer: `Which task should I move, and to when? For example: "Move the walk to 4 pm".` };
  const task = c.db.prepare("SELECT * FROM tasks WHERE id = ? AND patient_id = ?").get(s.task.id, c.patientId);
  if (!task) return { answer: "I can't find that task any more. Open the schedule to check it." };
  const date = s.date ?? task.start_at.slice(0, 10);
  const time = s.time ?? s.day_part?.default ?? null;
  if (!time && !s.date) return { answer: `When should **${esc(task.title)}** move to? Give a time, like "4 pm" or "tomorrow morning".`, frameSlots: { task } };
  const startAt = `${date}T${time ?? task.start_at.slice(11, 16)}`;
  if (task.constraint_type === "hard" || task.can_reschedule === 0 || task.category === "medication") return { ...refuseFixed(c, [task]), frameSlots: { task } };
  if (startAt === task.start_at) return { answer: `**${esc(task.title)}** is already at ${formatLocal(startAt)}.`, frameSlots: { task } };
  if (c.env.services?.noWrites) return { answer: "The AI model stopped partway through and may already have prepared this change. Check Pending changes before asking again.", frameSlots: { task } };
  const r = await createScheduleProposal(c.env, {
    reason: `Move "${task.title}" to ${formatLocal(startAt)} (asked: "${c.text.slice(0, 160)}")`,
    operations: [{ kind: "move", task_id: task.id, start_at: startAt, date, time: startAt.slice(11, 16) }],
    preferred: ["assistant", "scheduling"],
    onEvent: c.onEvent,
  });
  c.trace.push({ name: r.tool ?? "propose_schedule_changes", ok: r.ok, summary: r.ok ? "proposal created (needs approval)" : `failed: ${r.error?.message ?? "unavailable"}` });
  if (!r.ok) return { answer: `The scheduler didn't accept that change: ${esc(r.error?.message ?? "unavailable, please check")}. Nothing was changed.`, frameSlots: { task } };
  const row = r.proposal_id ? plain(c.db.prepare("SELECT * FROM schedule_proposals WHERE id = ? AND patient_id = ?").get(r.proposal_id, c.patientId)) : null;
  const validation = row ? parseJson(row.validation_json, null) : null;
  const waiting = c.db.prepare("SELECT reason FROM schedule_proposals WHERE patient_id = ? AND status = 'pending' AND operations_json LIKE ? ORDER BY created_at DESC LIMIT 1").get(c.patientId, `%${task.id}%`);
  if (validation?.blocking?.length)
    return { answer: `Moving **${esc(task.title)}** to **${formatLocal(startAt)}** clashes with the plan: ${esc(validation.blocking[0].message)}\n\nIt stays at ${formatLocal(task.start_at)}.${waiting ? ` Your earlier change is still waiting for approval: ${esc(waiting.reason.replace(/ \(asked:.*$/, ""))}.` : ""} Give me another time to check.`, frameSlots: { task, date } };
  const since = c.env.services?.turn?.startedAt ?? "";
  const replaced = c.db.prepare("SELECT COUNT(*) n FROM schedule_proposals WHERE patient_id = ? AND status = 'superseded' AND decided_at >= ? AND operations_json LIKE ?").get(c.patientId, since, `%${task.id}%`).n;
  const followUp = replaced ? " This replaces the change I suggested a moment ago." : "";
  return {
    answer: `Ready for your approval: move **${esc(task.title)}** from ${formatLocal(task.start_at)} to **${formatLocal(startAt)}**.${followUp}\n\nNothing changes until you tap **Approve**.`,
    voice: `I've prepared a change to move ${task.title} to ${formatLocal(startAt)}. Approve it on screen.`,
    frameSlots: { task, date },
  };
}

// ---------------------------------------------------------------- intent detection
function pickIntent(q, page) {
  if (/^(?:please\s+)?(?:can you\s+)?(?:log|note|record|jot down|write down|add (?:a |this )?(?:note|log entry|to the log))\b/.test(q) || /\b(?:add|put|save|log) (?:this|that|it|what you said) (?:in|to|into) the (?:caregiver )?log\b/.test(q)) return "log";
  if (/\b(?:call me|my name is)\s+[a-z]/.test(q) || /\b(?:turn|switch) (?:on|off) (?:voice|spoken) (?:replies|answers)\b/.test(q)) return "remember";
  if (/^(?:please\s+)?(?:can you\s+)?(?:move|reschedule|push|shift|postpone|bring forward)\b/.test(q)) return "move";
  if (/\b(?:where|which document|what document|show me)\b.*\b(?:prescribed|ordered|says?|written|documented|came from|source|recommended)\b/.test(q) || /\bshow me (?:the )?(?:source|document|where)\b/.test(q)) return "source";
  if (/\b(?:phone|number|contact|call|reach|email)\b/.test(q) && !/\bcall me\b/.test(q)) return "contact";
  if (
    /\b(?:can|could|may|should|is it (?:ok|okay|safe|fine) (?:for|if|to))\b.*\b(?:eat|drink)\b/.test(q) ||
    /\b(?:can|could|may|should)\b.*\b(?:have|try)\b.*\bfor (?:breakfast|lunch|dinner|supper|a snack|dessert)\b/.test(q)
  )
    return "meal_check";
  if (/\bmed(?:ication|icine)?s?\b|\bpills?\b|\btablets?\b|\bprescriptions?\b|\bdoses?\b/.test(q)) return "medications";
  if (/\bexercis\w*|\bphysical therapy\b|\bpt\b|\bstretch\w*|\bworkout\b/.test(q)) return "exercises";
  if (/\ballerg\w*/.test(q)) return "allergies";
  if (/\bappointments?\b|\bdoctor'?s? visits?\b|\bcheck-?ups?\b/.test(q)) return "appointments";
  if (/\bschedule\b|\bagenda\b|\btoday\b|\btomorrow\b|\bwhat'?s (?:on|next)\b|\bto-?do\b|\btasks?\b|\bplan for\b/.test(q)) return "schedule";
  if (/\bdiscrepanc\w*|\bconflict\w*|\bdisputed\b|\bdisagree\w*/.test(q)) return "discrepancies";
  if (/\b(?:likes?|prefer\w*|enjoy\w*|dislikes?|favou?rite|routine)\b/.test(q)) return "preferences";
  if (/^(?:help|hi|hello|hey|what can you do)\b/.test(q)) return "help";
  if (page?.path?.startsWith("/medications") && /\b(?:this|these|it)\b/.test(q)) return "medications";
  if (page?.path?.startsWith("/therapy") && /\b(?:this|these|it)\b/.test(q)) return "exercises";
  return "unknown";
}

function helpText(name) {
  return "I can look up " + name + "’s preferences with sources, show upcoming commitments and find unresolved differences between documents. I can also draft a schedule change for your review.\n\nTry **Get to know " + name + "** or ask **What is on today’s schedule?** To move a task, give its name and the new day or time.";
}

async function profileIntent(c) {
  const profile = await c.call("get_patient_profile", {});
  const prefs = await c.call("get_patient_preferences", {});
  if (!profile.ok || !prefs.ok) return { answer: "The introduction is unavailable. Open Patient overview to check the record." };
  const person = profile.data.patient;
  const facts = prefs.data.preferences
    .filter(p => p.record_status === "active")
    .map(p => ({ ...p, citations: (p.citations ?? []).filter(cite => cite.verified) }))
    .filter(p => p.citations.length);
  const { topic, offset = 0 } = c.frame.slots;
  const introduction = "**" + esc(person.display_name) + "**" + (person.preferred_name && person.preferred_name !== person.display_name ? " goes by " + esc(person.preferred_name) + "." : ".");
  const communication = /^(?:communicat|say )/.test(topic);
  const food = /food|meal|snack|eat/.test(topic);
  const order = !topic ? ["communication", "comfort", "food_like", "distress"]
    : communication ? ["communication"] : food ? ["food_like"]
    : topic === "likes and dislikes" ? ["food_like","food_dislike","distress","comfort"]
    : ["food_like","comfort"];
  // Cover different aspects first. Follow-ups continue through the same verified rows.
  const groups = order.map(category => facts.filter(p => p.category === category));
  const ranked = [...groups.flatMap(g => g.slice(0,1)), ...groups.flatMap(g => g.slice(1))];
  if (!topic) ranked.push(...facts.filter(p => !order.includes(p.category)));
  if (!ranked.length) return { answer: topic ? "I don’t see that preference in the verified records." : introduction + " No verified personal preferences are recorded yet. Ask the person or family what they enjoy and how they prefer to be supported." };
  if (offset >= ranked.length) return { answer: "That’s everything I found in the verified preferences. You can also ask about today’s plan." };
  const sample = ranked.slice(offset, offset + 5);
  const lead = offset ? "More from " + esc(c.name) + "’s profile"
    : !topic ? introduction : communication ? "How " + esc(c.name) + " communicates"
    : food ? "Foods " + esc(c.name) + " likes" : "From " + esc(c.name) + "’s recorded preferences";
  const labels = {food_like:"Likes", food_dislike:"Dislikes", routine:"Routine"};
  const points = sample.map(p => (labels[p.category] ? labels[p.category] + " · " : "") + esc(p.item) +
    (p.details ? " " + esc(p.details) : "") + (p.time_of_day ? " at " + esc(p.time_of_day) : "") + srcNote(p));
  const lines = points.slice(0,2);
  const rest = points.slice(2).join("\n");
  return {
    answer: [lead, ...points].join("\n"),
    brief: { lead, lines, rest },
    citations: cites(sample),
    card: makeCard({
      answer: lead,
      evidence: sample.map(p => evidence(p.item, p.citations)),
      method: "I checked the active, sourced preferences in " + esc(c.name) + "’s profile.",
    }),
  };
}

// ---------------------------------------------------------------- intents
async function logIntent(c) {
  const m = c.text.match(/^\s*(?:please\s+)?(?:can you\s+)?(?:log|note|record|jot down|write down|add (?:a |this )?(?:note|log entry|to the log))\s*(?:that|this|down|:|-)?\s*(.*)$/is);
  let body = (m?.[1] ?? "").trim();
  const refersBack = /^(?:that|this|it|what you (?:just )?said|the above|your (?:answer|reply)|so)?[.!?]*$/i.test(body) || /\b(?:what you (?:just )?said|your (?:last )?(?:answer|reply)|the above)\b/i.test(body);
  if (!body || refersBack) {
    return {
      answer: `I can only log things in your own words, not my earlier replies. Tell me what to record, for example: "Log that ${c.name} wants breakfast at 9 from now on."`,
    };
  }
  body = body.replace(/^[,:;-]\s*/, "");
  const r = await c.call("create_caregiver_log", { text: body, input_mode: c.mode === "voice" ? "voice" : "text" });
  if (!r.ok) return { answer: `I couldn't save that log entry: ${r.error?.message ?? "unavailable, please check"}. Nothing was changed.` };
  const d = r.data;
  const lines = (d.actions ?? []).filter((a) => a.label && a.action !== "none").map((a) => `- ${a.label}`);
  const cat = (d.category ?? "general_note").replace(/_/g, " ");
  const answer = `Saved to the caregiver log as **${cat}**:\n> ${esc(body)}\n\n${lines.length ? `What happened next:\n${lines.join("\n")}` : "Nothing else needed to change."}${d.scheduling_followups?.some((f) => f.followup === "routine_time_change") ? `\n\nThe schedule was not changed. Ask the scheduling assistant (with a model connected) or open the schedule to adjust the time; changes need your approval.` : ""}`;
  return {
    answer,
    voice: `Saved to the log as ${cat}. ${lines.length ? lines.map((l) => l.slice(2)).join(". ") : ""}`,
    citations: [d.log?.citation].filter(Boolean),
  };
}

function rememberIntent(c) {
  const nm = c.text.match(/\b(?:call me|my name is)\s+([A-Za-z][A-Za-z .'-]{0,30}?)(?:[.!,]|\s+(?:please|from now on|instead)|$)/i);
  try {
    if (nm) {
      const v = nm[1].trim();
      setMemory(c.db, c.caregiverId, null, "preferred_name", v);
      c.trace.push({ name: "remember_caregiver_preference", ok: true, summary: "preferred name saved" });
      return { answer: `Got it, I'll call you ${esc(v)}.` };
    }
    const on = /\b(?:turn|switch) on\b/.test(c.q);
    setMemory(c.db, c.caregiverId, null, "voice_replies", on ? "on" : "off");
    c.trace.push({ name: "remember_caregiver_preference", ok: true, summary: `voice replies ${on ? "on" : "off"}` });
    return { answer: `Spoken replies are now ${on ? "on" : "off"}.` };
  } catch (e) {
    return { answer: `I couldn't save that preference: ${e.message}` };
  }
}

async function moveIntent(c) {
  const m = c.text.match(/^\s*(?:please\s+)?(?:can you\s+)?(?:move|reschedule|push|shift|postpone|bring forward)\s+(?:the\s+|her\s+|his\s+)?(.+?)\s+(?:to|until|till|for|on)\s+(.+?)[.?!]*$/i);
  if (!m) return { answer: `Tell me which task and when, for example: "Move laundry to tomorrow afternoon".` };
  const what = m[1].replace(/\b(?:task|today'?s?|this morning'?s?)\b/gi, "").trim();
  const when = m[2];
  const date = resolveDatePhrase(when, c.now.date)?.date ?? (dayPart(when) || findClock(` at ${when}`) ? c.now.date : null);
  if (!date) return { answer: `I couldn't tell which day you mean by "${esc(when)}". Try "tomorrow afternoon" or "Friday at 3 pm".` };
  const part = dayPart(when);
  const clock = findClock(when.match(/^\d/) ? `at ${when}` : when) ?? null;
  const tasks = c.records("tasks", () => R.tasksBetween(c.db, c.patientId, `${addDays(c.now.date, -1)}T00:00`, `${addDays(c.now.date, 14)}T23:59`).filter((t) => t.status === "scheduled"));
  const words = normalizeText(what).split(/\s+/).filter((w) => w.length >= 3);
  const match = tasks
    .filter((t) => words.length && words.every((w) => normalizeText(`${t.title} ${t.category}`).includes(w)))
    .sort((a, b) => Math.abs(new Date(`${a.start_at}:00Z`) - new Date(`${c.now.local}:00Z`)) - Math.abs(new Date(`${b.start_at}:00Z`) - new Date(`${c.now.local}:00Z`)))[0];
  if (!match) return { answer: `I couldn't find an upcoming scheduled task matching "${esc(what)}". Open the schedule to check its name.` };
  if (match.constraint_type === "hard" || match.can_reschedule === 0)
    return { answer: `**${esc(match.title)}** (${formatLocal(match.start_at)}) has a documented fixed time, so I can't propose moving it. Please check with the care manager.` };
  const time = clock ?? part?.default ?? match.start_at.slice(11, 16);
  const startAt = `${date}T${time}`;
  if (startAt === match.start_at) return { answer: `**${esc(match.title)}** is already at ${formatLocal(startAt)}.` };
  const r = await createScheduleProposal(c.env, {
    reason: `Caregiver asked: "${c.text.slice(0, 200)}"`,
    operations: [{ kind: "move", task_id: match.id, start_at: startAt, date, time }],
    preferred: ["assistant", "scheduling"],
    onEvent: c.onEvent,
  });
  c.trace.push({ name: r.tool ?? "propose_schedule_changes", ok: r.ok, summary: r.ok ? "proposal created (needs approval)" : `failed: ${r.error?.message ?? "unavailable"}` });
  if (!r.ok) {
    if (r.error?.code === "unavailable") return { answer: `Scheduling changes aren't available yet, so I haven't changed anything. **${esc(match.title)}** is still at ${formatLocal(match.start_at)}.` };
    return { answer: `The scheduler didn't accept that change: ${esc(r.error?.message ?? "unavailable, please check")}. Nothing was changed.` };
  }
  const row = r.proposal_id ? plain(c.db.prepare("SELECT * FROM schedule_proposals WHERE id = ? AND patient_id = ?").get(r.proposal_id, c.patientId)) : null;
  const validation = row ? parseJson(row.validation_json, null) : r.data?.validation ?? null;
  if (validation?.blocking?.length) {
    const reason = validation.blocking[0].message || "A schedule constraint would be broken.";
    return { answer: "Moving **" + esc(match.title) + "** to **" + formatLocal(startAt) + "** conflicts with the existing schedule. " + esc(reason) + "\n\nThe task stays at " + formatLocal(match.start_at) + ". Give me a different day and time to check." };
  }
  const issues = [...(validation?.blocking ?? validation?.violations ?? validation?.issues ?? []), ...(validation?.warnings ?? [])].map((v) => `- ${esc(typeof v === "string" ? v : v.message ?? v.reason ?? JSON.stringify(v))}`);
  return {
    answer: `I've prepared a change for your approval: move **${esc(match.title)}** from ${formatLocal(match.start_at)} to **${formatLocal(startAt)}**.${issues.length ? ` The scheduler flagged ${issues.length} point${issues.length === 1 ? "" : "s"} to review (shown on the proposal).` : ""}\n\nUse **Approve** or **Reject** below. Nothing changes until you approve.`,
    voice: `I've prepared a change to move ${match.title} to ${formatLocal(startAt)}. Approve or reject it on screen.`,
  };
}

function pickByName(rows, text, field = "name") {
  const t = normalizeText(text);
  return rows.filter((r) => {
    const n = normalizeText(r[field] ?? "");
    const first = n.split(/\s+/)[0];
    // Whole words only: "walk" is not in "walker".
    const word = (s) => new RegExp(`(?:^|[^a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`).test(t);
    return n && (word(n) || (first.length >= 4 && word(first)));
  });
}

function lastAssistantText(history) {
  for (let i = history.length - 1; i >= 0; i--) if (history[i].role === "assistant") return history[i].text ?? history[i].content ?? "";
  return "";
}

// Current medications / exercises: the care workstream's tools decide what is current when they
// exist; rows are then read with their documented schedules and citations.
async function currentMeds(c) {
  if (findTool(["get_active_medications"])) {
    const r = await c.call("get_active_medications", {});
    if (r.ok) return R.medicationsByIds(c.db, c.patientId, [...(r.data?.medications ?? []), ...(r.data?.prn_medications ?? [])].map((m) => m.id).filter(Boolean));
  }
  return c.records("medications", () => R.activeMedications(c.db, c.patientId, c.now.date));
}

async function currentExercises(c) {
  if (findTool(["get_prescribed_exercises"])) {
    const r = await c.call("get_prescribed_exercises", {});
    if (r.ok) return R.exercisesByIds(c.db, c.patientId, (r.data?.exercises ?? []).map((e) => e.id).filter(Boolean));
  }
  return c.records("pt_exercises", () => R.exercises(c.db, c.patientId));
}

async function sourceIntent(c) {
  const wantsMed = /\bmed|pill|tablet|prescription|dose\b/.test(c.q) && !/\bexercis/.test(c.q);
  const wantsExercise = /\bexercis|stretch|therapy\b/.test(c.q) || (!wantsMed && c.page?.path?.startsWith("/therapy"));
  // Resolve "this exercise/medication": named in the question, else on screen, else in the last reply.
  const recent = lastAssistantText(c.history);
  const pageText = `${c.page?.path ?? ""} ${c.page?.detail ?? ""}`;
  if (wantsExercise || (!wantsMed && !c.page?.path?.startsWith("/medications"))) {
    const all = await currentExercises(c);
    if (!all.length) return { answer: `There are no exercises in ${c.name}'s records yet.` };
    const byId = all.filter((e) => pageText.includes(e.id));
    let chosen = byId.length ? byId : pickByName(all, c.text);
    if (!chosen.length) chosen = pickByName(all, recent);
    if (!chosen.length) chosen = all;
    const lines = chosen.slice(0, 6).map((e) => `- **${esc(e.name)}**${disputed(e)}: ${sourceLines(e)}`);
    return {
      answer: `${chosen.length === 1 ? "Here is where this exercise is documented" : "Here is where each exercise is documented"} (open a source to see the page):\n${lines.join("\n")}`,
      citations: cites(chosen.slice(0, 6)),
    };
  }
  const meds = await currentMeds(c);
  if (!meds.length) return { answer: `There are no medications in ${c.name}'s records yet.` };
  const byId = meds.filter((m) => pageText.includes(m.id));
  let chosen = byId.length ? byId : pickByName(meds, c.text);
  if (!chosen.length) chosen = pickByName(meds, recent);
  if (!chosen.length) chosen = meds;
  return {
    answer: `Here is where ${chosen.length === 1 ? "this medication is" : "each medication is"} documented:\n${chosen
      .slice(0, 8)
      .map((m) => `- **${esc(m.name)}**${disputed(m)}: ${sourceLines(m)}`)
      .join("\n")}`,
    citations: cites(chosen.slice(0, 8)),
  };
}

function sourceLines(row) {
  const list = (row.citations ?? []).filter(sourced).slice(0, 3);
  if (!list.length) return "no source document on file";
  return list.map((x) => `${esc(x.document_title || x.filename || "document")}${x.page ? `, p. ${x.page}` : ""} — "${esc(x.quote.slice(0, 160))}"${x.verified ? "" : " (quote not verified)"}`).join("; ");
}

const RELATIONS = ["daughter", "son", "wife", "husband", "spouse", "partner", "sister", "brother", "niece", "nephew", "granddaughter", "grandson", "grandchild", "friend", "neighbor", "neighbour", "proxy", "mother", "father", "cousin", "aunt", "uncle"];
const PROVIDER_WORDS = /\b(doctor|dr\.?|physician|nurse|therapist|pharmacy|pharmacist|clinic|agency|cardiologist|dentist|pcp|home health|provider|office)\b/;

async function contactIntent(c) {
  const rel = RELATIONS.find((r) => new RegExp(`\\b${r}s?\\b`).test(c.q));
  const providerAsk = PROVIDER_WORDS.test(c.q) && !rel;
  if (providerAsk) {
    const r = await c.call("get_healthcare_providers", {});
    if (!r.ok) return { answer: `Provider details are unavailable right now, please check the Overview page.` };
    let list = r.data.providers ?? [];
    const kw = c.q.match(PROVIDER_WORDS)?.[1];
    const named = pickByName(list, c.text);
    if (named.length) list = named;
    else if (kw && !/provider|doctor/.test(kw)) list = list.filter((p) => normalizeText(`${p.role} ${p.organization} ${p.name}`).includes(kw.replace(/\.$/, "")));
    if (!list.length) return { answer: `I couldn't find that provider in ${c.name}'s records.` };
    return {
      answer: list
        .slice(0, 6)
        .map((p) => `- **${esc(p.name)}**${p.role ? ` (${esc(p.role)})` : ""}${p.organization ? `, ${esc(p.organization)}` : ""}: ${p.phone ? `[${esc(p.phone)}](tel:${p.phone.replace(/[^\d+]/g, "")})` : "no phone on file"}${disputed(p)}${srcNote(p)}`)
        .join("\n"),
      citations: cites(list.slice(0, 6)),
      voice: list
        .slice(0, 2)
        .map((p) => `${p.name}${p.role ? `, ${p.role}` : ""}: ${p.phone ?? "no phone on file"}`)
        .join(". "),
    };
  }
  const r = await c.call("get_emergency_contacts", {});
  if (!r.ok) return { answer: `Contacts are unavailable right now, please check the Overview page.` };
  let list = r.data.emergency_contacts ?? [];
  if (rel) list = list.filter((p) => normalizeText(`${p.relationship ?? ""} ${p.notes ?? ""}`).includes(rel.replace(/s$/, "")));
  const named = pickByName(r.data.emergency_contacts ?? [], c.text);
  if (!rel && named.length) list = named;
  if (!list.length) return { answer: rel ? `${c.name}'s records don't list a ${rel} as a contact.` : `There are no emergency contacts in ${c.name}'s records yet.` };
  const fmt = (p) =>
    `- **${esc(p.name)}**${p.relationship ? ` (${esc(p.relationship)})` : ""}: ${p.phone ? `[${esc(p.phone)}](tel:${p.phone.replace(/[^\d+]/g, "")})` : "no phone on file"}${p.alt_phone ? `, alt. ${esc(p.alt_phone)}` : ""}${p.is_healthcare_proxy ? " · healthcare proxy" : ""}${disputed(p)}${srcNote(p)}`;
  return {
    answer: `${rel ? `${c.name}'s ${rel}:` : `${c.name}'s emergency contacts:`}\n${list.slice(0, 6).map(fmt).join("\n")}`,
    citations: cites(list.slice(0, 6)),
    card: makeCard({
      answer: list.length === 1 ? `${list[0].name}${list[0].relationship ? ` (${list[0].relationship})` : ""}: ${list[0].phone ?? "no phone on file"}.` : `${list.length} contacts on file for ${c.name}.`,
      evidence: list.slice(0, 6).map((p) => evidence(`${p.name}${p.relationship ? ` (${p.relationship})` : ""}: ${p.phone ?? "no phone on file"}`, p.citations ?? [])),
      method: rel ? `Looked for a ${rel} in ${c.name}'s contact list.` : `Read ${c.name}'s contact list.`,
      ask: askFrom(approvedFacts(c.db, c.patientId, c.now.date)),
    }),
    voice: list
      .slice(0, 2)
      .map((p) => `${p.name}${p.relationship ? `, ${p.relationship}` : ""}: ${p.phone ?? "no phone on file"}`)
      .join(". "),
  };
}

const MEAL_WORDS = /\b(breakfast|lunch|dinner|supper|snack|meal)\b/;

async function mealIntent(c) {
  // "Can he have chocolate?" / "he's asking for juice": a quick check against the records only. The
  // specialist check saves a history row and is kept for "can he eat <a described meal>".
  const quick = FOOD_ASK.test(c.q);
  const m = c.text.match(/\b(?:eat|have|drink|try|(?:give|offer) (?:him|her|them)|asking (?:me )?for|wants?)\s+(?:some\s+|a\s+|an\s+|the\s+|more\s+)?(.+?)(?:\s+for\s+(?:breakfast|lunch|dinner|supper|a snack|snack))?[?.!]*$/i);
  // "What should he eat for snack?" names no food: answer from the notes instead of checking "for snack".
  const meal = (m?.[1] ?? "").replace(/^for\s+(?:breakfast|lunch|dinner|supper|a snack|snack|dessert)\b/i, "").trim();
  if (!meal) return foodNotesAnswer(c);
  const out = [];
  // Specialist meal check (nutrition workstream) when available.
  const def = quick ? null : findTool(CANDIDATES.mealCheck);
  if (def) {
    const input = adaptInput(def, [
      [["description", "meal", "meal_description", "text", "food", "query"], meal],
      [["items", "foods", "ingredients"], meal.split(/,|\band\b|\bwith\b/).map((s) => s.trim()).filter(Boolean)],
    ]);
    if (input) {
      const r = await c.call(def.name, input, { preferred: ["assistant", "nutrition"] });
      if (r.ok) out.push(renderMealCheck(r.data));
    }
  }
  // Deterministic cross-check against recorded allergies, dislikes and restrictions.
  const allergies = c.records("allergies", () => R.allergies(c.db, c.patientId));
  const restrictions = c.records("dietary_restrictions", () => R.dietaryRestrictions(c.db, c.patientId));
  const dislikes = c.records("food_dislikes", () => R.preferences(c.db, c.patientId, "food_dislike"));
  const mealN = normalizeText(meal);
  const hits = (rows, field) => rows.filter((r) => {
    const v = normalizeText(r[field] ?? "");
    const stem = v.replace(/(es|s)$/, "");
    return v && (mealN.includes(v) || (stem.length >= 4 && mealN.includes(stem)));
  });
  // An allergen is matched by its own name ("Kiwi fruit" -> kiwi), so "a kiwi smoothie" matches.
  const named = (a) => recordKeys("allergy", a).some((k) => new RegExp(`\\b${k}(?:s|es)?\\b`).test(mealN) || new RegExp(`\\b${k.replace(/(?:es|s)$/, "")}(?:s|es)?\\b`).test(mealN));
  const foodAllergies = allergies.filter((a) => a.category === "food" || a.category === "other" || !a.category);
  const allergyHits = [...new Set([...hits(foodAllergies, "substance"), ...foodAllergies.filter(named)])];
  // The built-in dish check (no model, nothing saved) knows hidden sources: satay has peanut sauce.
  // Its allergy findings, and the specialist check's, decide the answer as much as a name match does.
  let checked = null;
  try {
    checked = await checkMealCompatibility({ db: c.db, patientId: c.patientId, caregiverId: c.caregiverId, description: meal, useModel: false, save: false, today: c.now.date });
  } catch {
    checked = null;
  }
  const specialist = out.length ? c.calls.find((x) => CANDIDATES.mealCheck.includes(x.name))?.data : null;
  const conflictFindings = [...(checked?.findings ?? []), ...(specialist?.findings ?? [])].filter((f) => f.kind === "allergy" && /conflict/.test(f.category ?? ""));
  const findingsSeen = new Set();
  const findingLines = conflictFindings.filter((f) => !findingsSeen.has(f.title) && findingsSeen.add(f.title));
  const conflict = allergyHits.length > 0 || findingLines.length > 0;
  const confirmed = allergyHits.length > 0 || findingLines.some((f) => f.category === "confirmed_conflict");
  const allergenLabels = [...new Set([...allergyHits.map((a) => a.substance.toLowerCase()), ...findingLines.map((f) => (f.title.match(/^(?:Contains|May contain)\s+(.+?)\s*\(/i)?.[1] ?? "").toLowerCase()).filter(Boolean)])];
  const dislikeHits = hits(dislikes, "item");
  const lines = [];
  for (const a of allergyHits) lines.push(`- **Allergy on record: ${esc(a.substance)}**${a.reaction ? ` (${esc(a.reaction)})` : ""}${disputed(a)}${srcNote(a)} — do not serve it without checking with the care team.`);
  for (const f of findingLines) lines.push(`- **${esc(f.title)}**${f.detail ? `: ${esc(f.detail)}` : ""}${srcNote({ citations: f.citations ?? [] })} — do not serve it without checking with the care team.`);
  for (const p of dislikeHits) lines.push(`- ${c.name} dislikes **${esc(p.item)}**${srcNote(p)}.`);
  const restr = restrictions.map((r) => `- ${esc(r.description)}${disputed(r)}${srcNote(r)}`);
  const verdict = conflict
    ? `**No — I found ${confirmed ? "a match" : "a possible match"} between ${esc(meal)} and something ${esc(c.name)} is allergic to${allergenLabels.length ? ` (${esc(allergenLabels.join(", "))})` : ""}.**`
    : dislikeHits.length
      ? `${esc(meal)} includes something ${c.name} doesn't like.`
      : `I found no recorded allergy or dislike matching "${esc(meal)}".`;
  const parts = [verdict];
  if (out.length) parts.push(out.join("\n"));
  if (lines.length) parts.push(lines.join("\n"));
  if (restr.length) parts.push(`Dietary restrictions to check it against:\n${restr.join("\n")}`);
  if (!conflict && allergies.length) parts.push(`Allergies on record:\n${allergies.map((a) => `- ${esc(a.substance)}${a.reaction ? ` (${esc(a.reaction)})` : ""}${disputed(a)}${srcNote(a)}`).join("\n")}`);
  // Today's notes about eating (a loose tooth, what was eaten at school) bear on any food question.
  const notes = foodNotes(c, meal);
  if (notes.length) parts.push(`From today's notes:\n${factLines(notes)}`);
  if (!conflict) parts.push(`_This is a records check, not a clinical approval. Ingredients I can't see (sauces, seasonings, portion size) still need checking against the restrictions above._`);
  if (!allergies.length) parts.push(`_No allergies are recorded — that does not mean ${c.name} has none._`);
  return {
    answer: parts.join("\n\n"),
    citations: [...cites([...allergyHits, ...dislikeHits, ...restrictions]), ...cites(findingLines), ...(conflict ? [] : cites(allergies)), ...notes.flatMap((f) => f.citations ?? []).filter(sourced)],
    card: makeCard({
      answer: verdict.replace(/\*/g, ""),
      evidence: [
        ...allergyHits.map((a) => evidence(`Allergy: ${a.substance}${a.reaction ? ` (${a.reaction})` : ""}${cardDispute(a)}`, a.citations ?? [])),
        ...findingLines.map((f) => evidence(f.title, f.citations ?? [])),
        ...dislikeHits.map((d) => evidence(`Dislikes ${d.item}`, d.citations ?? [])),
        ...(conflict ? [] : allergies.map((a) => evidence(`Allergy: ${a.substance}${a.reaction ? ` (${a.reaction})` : ""}${cardDispute(a)}`, a.citations ?? []))),
        ...restrictions.map((r) => evidence(r.description, r.citations ?? [])),
        ...factEvidence(notes),
      ],
      method: `Checked “${meal}” against recorded allergies, dislikes and diet restrictions, and today's food notes. A records check, not a clinical approval.`,
    }),
    voice: `${verdict.replace(/\*/g, "")} ${restr.length ? `There ${restr.length === 1 ? "is one dietary restriction" : `are ${restr.length} dietary restrictions`} to check; details are on screen.` : ""}`,
  };
}

function foodNotes(c, meal = "") {
  const facts = approvedFacts(c.db, c.patientId, c.now.date).filter((f) => f.kind === "today");
  return relevantFacts(`food ${meal}`, facts, { max: 2, min: 2, names: patientNameList(c.patient) });
}

/** A food question that names no food: the family's food notes and the allergy list, no verdict. */
function foodNotesAnswer(c) {
  const facts = approvedFacts(c.db, c.patientId, c.now.date);
  const notes = relevantFacts(`food ${c.text}`, facts, { max: 4, min: 2, names: patientNameList(c.patient), kinds: ["preference", "today"] });
  const allergies = facts.filter((f) => f.kind === "allergy");
  const parts = [notes.length ? `What ${c.name}'s notes say about food:\n${factLines(notes)}` : `${c.name}'s notes don't say what to offer.`];
  if (allergies.length) parts.push(`Allergies on record:\n${factLines(allergies)}`);
  parts.push(`If you're unsure, ask the family.`);
  return {
    answer: parts.join("\n\n"),
    citations: [...notes, ...allergies].flatMap((f) => f.citations ?? []).filter(sourced),
    card: makeCard({ answer: notes.length ? `What ${c.name}'s notes say about food.` : `${c.name}'s notes don't say what to offer.`, evidence: factEvidence([...notes, ...allergies]), method: "No food was named, so I gathered the family's food notes and the allergy list.", ask: askFrom(facts) }),
  };
}

function renderMealCheck(d) {
  if (!d || typeof d !== "object") return "";
  const verdict = d.verdict ?? d.category_label ?? d.category ?? d.status ?? d.result ?? (typeof d.compatible === "boolean" ? (d.compatible ? "compatible" : "not compatible") : null) ?? (typeof d.ok === "boolean" ? (d.ok ? "no issues found" : "issues found") : null);
  const issues = [d.findings, d.issues, d.conflicts, d.warnings, d.flags, d.problems].find(Array.isArray) ?? [];
  const lines = issues.slice(0, 6).map((i) => `- ${esc(typeof i === "string" ? i : i.title ?? i.message ?? i.reason ?? i.description ?? JSON.stringify(i))}`);
  return `Nutrition check${verdict ? `: **${esc(String(verdict).replace(/_/g, " "))}**` : ""}${lines.length ? `\n${lines.join("\n")}` : ""}`;
}

function scheduleLine(s) {
  const when = s.time_of_day ?? (s.meal_anchor ? `${s.anchor_offset_minutes ? `${Math.abs(s.anchor_offset_minutes)} min ${s.anchor_offset_minutes < 0 ? "before" : "after"} ` : "with "}${s.meal_anchor}` : null);
  return when;
}

async function medsIntent(c) {
  const meds = await currentMeds(c);
  if (!meds.length) return { answer: `There are no active medications in ${c.name}'s records yet.` };
  if (/\b(?:did|has|was|were|already|recorded|reported)\b.*\b(?:take|taken|given|received|administered|recorded|reported)\b/.test(c.q)) {
    const day = c.frame.slots.date || c.now.date;
    const schedule = await c.call("get_schedule", { start_date: day, end_date: day });
    if (!schedule.ok) return { answer: "I couldn’t check the medication reports. Intake is unconfirmed." };
    const { time, day_part } = c.frame.slots;
    const range = PART_RANGE[day_part?.part];
    const doses = schedule.data.tasks.filter(t => {
      const at = t.start_at.slice(11, 16);
      return t.medication && (time ? at === time : !range || (at >= range[0] && at < range[1]));
    });
    const lines = doses.map(t => `${clock(t.start_at)} ${t.title} — ${t.medication_report?.label ?? "No report · intake unconfirmed"}`);
    return { answer: lines.length ? `Medication reports for ${day}:\n${lines.join("\n")}` : "No matching scheduled dose found for that time. Intake is unconfirmed." };
  }
  const anchor = c.q.match(/\b(before|with|after)\s+(breakfast|lunch|dinner|supper|bed(?:time)?)\b/);
  const partOfDay = c.q.match(/\b(morning|afternoon|evening|night|bedtime)\b/);
  let list = meds;
  let heading = `${c.name}'s active medications`;
  if (anchor) {
    const rel = anchor[1];
    const meal = anchor[2] === "supper" ? "dinner" : anchor[2].startsWith("bed") ? "bedtime" : anchor[2];
    const textRe = new RegExp(`\\b${rel}\\s+(?:${meal}|${meal === "dinner" ? "supper|evening meal" : meal})\\b|${rel === "before" ? "empty stomach" : "\\b$^"}`, "i");
    list = meds.filter(
      (m) =>
        m.schedules.some((s) => s.meal_anchor === meal && (rel === "before" ? (s.anchor_offset_minutes ?? 0) < 0 : rel === "after" ? (s.anchor_offset_minutes ?? 0) > 0 : (s.anchor_offset_minutes ?? 0) === 0)) ||
        textRe.test(`${m.sig ?? ""} ${m.food_instructions ?? ""} ${m.special_instructions ?? ""}`),
    );
    heading = `Medications documented to be taken ${rel} ${meal}`;
    if (!list.length) {
      const morning = meds.filter((m) => m.schedules.some((s) => (s.time_of_day && s.time_of_day < "12:00") || s.meal_anchor === "breakfast") || /\bmorning|breakfast\b/i.test(m.sig ?? ""));
      return {
        answer: `No medication in ${c.name}'s records is documented as taken ${rel} ${meal}.${morning.length ? `\n\nMorning medications on record:\n${morning.map((m) => medBullet(m)).join("\n")}` : ""}`,
        citations: cites(morning),
      };
    }
  } else if (partOfDay) {
    const p = partOfDay[1];
    const range = { morning: ["04:00", "12:00", "breakfast"], afternoon: ["12:00", "17:00", "lunch"], evening: ["17:00", "21:00", "dinner"], night: ["19:00", "23:59", "bedtime"], bedtime: ["19:00", "23:59", "bedtime"] }[p];
    list = meds.filter((m) => m.schedules.some((s) => (s.time_of_day && s.time_of_day >= range[0] && s.time_of_day < range[1]) || s.meal_anchor === range[2]) || new RegExp(`\\b${p}|${range[2]}\\b`, "i").test(m.sig ?? ""));
    heading = `Medications documented for the ${p}`;
    if (!list.length) return { answer: `No medication in ${c.name}'s records is documented for the ${p}.` };
  } else {
    const named = pickByName(meds, c.text);
    if (named.length) {
      list = named;
      heading = named.length === 1 ? `${named[0].name}` : heading;
    }
  }
  // "Where does Mom keep his medicine?": the records hold directions, not where the medicine is kept.
  const where = /\bwhere\b/.test(c.q) && /\b(?:keep|keeps|kept|store|stored|find|put|is|are)\b/.test(c.q);
  const facts = where ? approvedFacts(c.db, c.patientId, c.now.date) : [];
  const reach = facts.filter((f) => f.kind === "today" && /\b(?:text|call)\b/i.test(f.text));
  const intro = where ? `${c.name}'s records don't say where the medicine is kept, and I won't guess. Ask the family${reach.length ? `:\n${factLines(reach)}` : "."}\n\n` : "";
  return {
    answer: `${intro}${heading}:\n${list.map((m) => medBullet(m)).join("\n")}\n\n_Directions are shown as documented. Questions about doses or timing go to the prescriber or pharmacist._`,
    citations: [...cites(list), ...reach.flatMap((f) => f.citations ?? []).filter(sourced)],
    card: makeCard({
      answer: where ? `${c.name}'s records don't say where the medicine is kept.` : `${heading}, as documented.`,
      evidence: list.map((m) => evidence(`${medName(m)}: ${m.sig || [m.dose, m.frequency_text].filter(Boolean).join(", ") || "directions not recorded"}${cardDispute(m)}`, m.citations ?? [])),
      method: where ? "The records hold the directions, not where the medicine is kept." : "Read the active medicines and their documented directions.",
      ask: where ? askFrom(facts) : null,
    }),
    voice: `${heading}: ${list.map((m) => `${medName(m)}${m.sig ? `, ${m.sig}` : ""}`).join("; ")}.`,
  };
}

const medName = (m) => (m.strength && !normalizeText(m.name).includes(normalizeText(m.strength)) ? `${m.name} ${m.strength}` : m.name);

function medBullet(m) {
  const times = m.schedules.map(scheduleLine).filter(Boolean);
  return `- **${esc(medName(m))}** — ${esc(m.sig || [m.dose, m.frequency_text].filter(Boolean).join(", ") || "directions not recorded")}${times.length ? ` (${esc([...new Set(times)].join(", "))})` : ""}${m.prn ? " · as needed" : ""}${disputed(m)}${srcNote(m)}`;
}

async function exercisesIntent(c) {
  const list = await currentExercises(c);
  const day = /\btomorrow\b/.test(c.q) ? addDays(c.now.date, 1) : c.now.date;
  const tasks = c.records("therapy_tasks", () => R.tasksBetween(c.db, c.patientId, `${day}T00:00`, `${day}T23:59`).filter((t) => t.category === "therapy"));
  if (!list.length && !tasks.length) return { answer: `There are no physical therapy exercises in ${c.name}'s records yet.` };
  const dose = (e) => [e.sets && `${e.sets} sets`, e.reps && `${e.reps} reps`, e.hold_seconds && `hold ${e.hold_seconds}s`, e.duration_minutes && `${e.duration_minutes} min`, e.times_per_day && `${e.times_per_day}× a day`, e.days_per_week && `${e.days_per_week} days a week`].filter(Boolean).join(", ");
  const parts = [];
  if (tasks.length) parts.push(`Scheduled ${day === c.now.date ? "today" : "tomorrow"}:\n${tasks.map((t) => `- ${t.start_at.slice(11, 16)} ${esc(t.title)}${t.status !== "scheduled" ? ` (${t.status})` : ""}`).join("\n")}`);
  if (list.length)
    parts.push(
      `Exercises in the therapy plan:\n${list
        .map((e) => `- **${esc(e.name)}**${dose(e) ? ` — ${esc(dose(e))}` : ""}${e.assistance ? ` · ${esc(e.assistance)}` : ""}${e.precautions ? ` · Precautions: ${esc(e.precautions)}` : ""}${disputed(e)}${srcNote(e)}`)
        .join("\n")}`,
    );
  if (!tasks.length && list.length) parts.push(`_No therapy tasks are on the schedule for ${day === c.now.date ? "today" : "that day"}; follow the frequency in the plan above._`);
  return {
    answer: parts.join("\n\n"),
    citations: cites(list),
    voice: list.length ? `${c.name}'s plan has ${list.length} exercise${list.length === 1 ? "" : "s"}: ${list.map((e) => `${e.name}${dose(e) ? `, ${dose(e)}` : ""}`).join("; ")}.` : undefined,
  };
}

async function allergiesIntent(c) {
  const r = await c.call("get_patient_allergies", {});
  if (!r.ok) return { answer: "Allergy information is unavailable right now, please check the Overview page." };
  const list = r.data.allergies ?? [];
  if (!list.length) return { answer: `No allergies are recorded for ${c.name}. That does not mean ${c.name} has none — check with the care manager if unsure.` };
  return {
    answer: `${c.name}'s recorded allergies:\n${list.map((a) => `- **${esc(a.substance)}** (${a.category})${a.reaction ? ` — ${esc(a.reaction)}` : ""}${a.severity ? `, ${esc(a.severity)}` : ""}${disputed(a)}${srcNote(a)}`).join("\n")}`,
    citations: cites(list),
    card: makeCard({
      answer: `${c.name} is recorded as allergic to ${list.map((a) => a.substance).join(", ")}.`,
      evidence: list.map((a) => evidence(`${a.substance} (${a.category})${a.reaction ? `: ${a.reaction}` : ""}${a.severity ? `, ${a.severity}` : ""}${a.record_status === "conflict" ? " (disputed between sources)" : ""}`, a.citations ?? [])),
      method: "Read the allergies recorded from the family's documents. Only the parents can change one.",
    }),
    voice: `${c.name} is recorded as allergic to ${list.map((a) => a.substance).join(", ")}.`,
  };
}

function appointmentsIntent(c) {
  let list = c.records("appointments", () => R.appointmentsBetween(c.db, c.patientId, c.now.local, `${addDays(c.now.date, 60)}T23:59`));
  if (/\bdent(?:al|ist)\b/.test(c.q)) {
    list = list.filter(a => /\bdent(?:al|ist)\b/i.test([a.title,a.provider_name].join(" ")));
    if (!list.length) return {answer:"I don’t see a dental appointment in the next 60 days. Check with the family."};
  }
  if (!list.length) return { answer: `There are no upcoming appointments in ${c.name}'s records for the next 60 days.` };
  return {
    answer: `Upcoming appointments:\n${list
      .slice(0, 8)
      .map((a) => `- **${formatLocal(a.starts_at)}** — ${esc(a.title)}${a.provider_name ? ` with ${esc(a.provider_name)}` : ""}${a.location ? `, ${esc(a.location)}` : ""}${a.prep_instructions ? `. Prep: ${esc(a.prep_instructions)}` : ""}${disputed(a)}${srcNote(a)}`)
      .join("\n")}`,
    citations: cites(list.slice(0, 8)),
    voice: `Next: ${list
      .slice(0, 2)
      .map((a) => `${a.title} on ${formatLocal(a.starts_at)}`)
      .join("; ")}.`,
  };
}

async function scheduleIntent(c) {
  if (c.frame.slots.visit_hours) {
    const shift = await c.call("get_shift", {});
    if (!shift.ok) return { answer: "I couldn’t check your visit hours. Please check the calendar." };
    const { window, now } = shift.data;
    if (!window) return { answer: "I don’t see duty hours for you today. Check with the family to confirm who’s covering." };
    const active = window.start <= now && now < window.end;
    return { answer: "Your scheduled visit today runs from " + clock(window.start) + " to " + clock(window.end) + "." +
      (active ? " You’re scheduled now." : " You’re outside those hours now."), citations: [] };
  }
  const day = c.frame.slots.date ?? resolveDatePhrase(c.text, c.now.date)?.date ?? c.now.date;
  let tasks = null;
  // The scheduling workstream's view decides what is on the schedule when it is available.
  if (findTool(["get_schedule"])) {
    const r = await c.call("get_schedule", { start_date: day, end_date: day });
    const list = r.ok ? [r.data?.tasks, r.data?.days?.flatMap?.((d) => d.tasks ?? [])].find((x) => Array.isArray(x) && x.length) : null;
    if (r.ok) {
      const ids = new Set((list ?? []).map((t) => t.id).filter(Boolean));
      tasks = R.tasksOnDay(c.db, c.patientId, day).filter(t => ids.has(t.id));
    }
  }
  if (!tasks) tasks = c.records("tasks", () => R.tasksOnDay(c.db, c.patientId, day));
  const label = day === c.now.date ? "today" : day === addDays(c.now.date, 1) ? "tomorrow" : formatLocal(day);
  if (c.frame.slots.school_day) {
    const school = tasks.filter(t => /\bschool\b/i.test(t.title) && ["scheduled", "in_progress", "completed"].includes(t.status));
    const lead = school.length ? "School-related entries for " + label + "." : "I don’t see a school entry for " + label + ".";
    const lines = school.map(t => clock(t.start_at) + " · " + esc(t.title));
    lines.push("Check the school calendar to confirm attendance.");
    return { answer: [lead, ...lines].join("\n"), brief: { lead, lines, rest: "" }, citations: school.flatMap(t => taskCites(c, t)) };
  }
  if (!tasks.length) return { answer: `Nothing is on ${c.name}'s schedule for ${label} yet.` };
  if (c.frame.slots.full_day) {
    const { show, period } = c.frame.slots;
    let heading = esc(c.name) + "’s schedule for " + label;
    if (show === "completed") {
      tasks = tasks.filter(t => t.status === "completed");
      if (!tasks.length) return { answer: "Nothing is marked done on the calendar for " + label + ".", citations: [] };
      heading = "Marked done on the calendar for " + label;
    } else if (show === "remaining") {
      const from = period?.start ?? "00:00";
      const until = period?.end ?? "24:00";
      tasks = tasks.filter(t => ["scheduled", "in_progress"].includes(t.status) &&
        t.start_at < day + "T" + until && R.taskEnd(t) > day + "T" + from &&
        (t.status === "in_progress" || (t.latest_end || R.taskEnd(t)) > c.now.local));
      const range = label + (period ? " (" + period.part + ")" : "");
      if (!tasks.length) return { answer: "I don’t see any current or upcoming activities for " + range + ".", citations: [] };
      heading = "Current and upcoming for " + range;
    }
    const lead = heading + " · " + tasks.length + (tasks.length === 1 ? " item" : " items");
    const timeLabel = t => {
      if (show === "remaining" && t.latest_end) return "Due by " + clock(t.latest_end);
      return t.start_at.startsWith(day) ? clock(t.start_at) : "Until " + clock(R.taskEnd(t));
    };
    const rest = tasks.map(t => "- **" + timeLabel(t) + "** · " + esc(t.title) +
      (t.status === "scheduled" ? "" : " (" + t.status + ")")).join("\n");
    return { answer: lead + "\n" + rest, brief: { lead, lines: [], rest, agenda: true }, citations: tasks.flatMap(t => taskCites(c, t)) };
  }
  const upcoming = day === c.now.date ? tasks.filter((t) => t.start_at >= c.now.local && t.status === "scheduled") : tasks;
  return {
    brief: {
      lead: esc(c.name) + "’s schedule for " + label + (upcoming.length ? " · Up next" : " · No upcoming tasks"),
      lines: upcoming.slice(0,2).map(t => clock(t.start_at) + " · " + esc(t.title)),
    },
    citations: upcoming.slice(0,2).flatMap(t => taskCites(c,t)),
    answer: `${c.name}'s schedule for ${label}:\n${tasks
      .map((t) => `- ${t.start_at.slice(11, 16)} ${esc(t.title)}${t.constraint_type === "hard" ? " · fixed time" : ""}${t.status !== "scheduled" ? ` · ${t.status}` : ""}`)
      .join("\n")}`,
    voice: upcoming.length ? `Next up: ${upcoming
      .slice(0, 3)
      .map((t) => `${t.title} at ${t.start_at.slice(11, 16)}`)
      .join("; ")}.` : `Everything on ${label}'s schedule has a status recorded.`,
  };
}

async function discrepanciesIntent(c) {
  const r = await c.call("get_open_discrepancies", {});
  if (!r.ok) return { answer: "Discrepancies are unavailable right now, please check the Overview page." };
  const list = r.data.discrepancies ?? [];
  if (!list.length) return { answer: `There are no open discrepancies in ${c.name}'s records.` };
  return {
    answer: `Open discrepancies (sources disagree — only the care team can resolve these):\n${list
      .slice(0, 8)
      .map((d) => `- **${d.severity.replace("_", " ")}** — ${esc(d.description)}`)
      .join("\n")}`,
  };
}

async function preferencesIntent(c) {
  // A past event is a question about a particular subject, not a request
  // for the full preference list. The model and offline paths use the same notes.
  if (/^did /.test(c.q)) {
    const question = personalQuestion(c.q.replace(/^did /,"does "), patientNameList(c.patient));
    if (question?.kind === "interest") return personalAnswer(question, approvedFacts(c.db,c.patientId,c.now.date), c.name);
  }
  const favourite = c.q.match(/\bfavou?rite ([a-z]+)\b/);
  if (favourite && !/^(?:foods?|meals?|snacks?|things?|activities|to)$/.test(favourite[1])) {
    const hits = preferenceEvidence(c.q, approvedFacts(c.db, c.patientId, c.now.date))?.filter(f => !f.status && f.citations.some(v => v.verified));
    return hits?.length ? { answer: factLines(hits), citations: cites(hits), notesSearch: false }
      : { answer: "I don’t see a favourite " + favourite[1] + " in the family’s notes.", citations: [], notesSearch: false };
  }
  // Prefer a cited passage for a specific interest, item location or named
  // routine. Keep the normal category answer when there is no direct match.
  if (/^(?:where (?:is|are|do)|what (?:does|do) .+ (?:like|enjoy|love) to|what(?: is|'s) .+ routine\b|what helps with )/.test(c.q)) {
    const hits = exactPreferences(c.lookup, approvedFacts(c.db, c.patientId, c.now.date), patientNameList(c.patient));
    if (hits.length) return { answer: factLines(hits), citations: cites(hits), notesSearch: false };
  }
  // Ask about one thing, get that thing: how they communicate, what helps, what upsets them.
  const groups = /\bsays? (?:yes|no)\b|communicat|\btalk|talker|\bsign|understand|\bpoint\b|\bchoices?\b/.test(c.q)
    ? ["communication"]
    : /\bcalm|soothe|comfort|\bhelps?\b|settle/.test(c.q)
      ? ["comfort", "distress"]
      : /\bupset|scare|trigger|meltdown|\bhate|bother/.test(c.q)
        ? ["distress", "comfort"]
        : null;
  if (groups) {
    const all = await c.call("get_patient_preferences", {});
    if (!all.ok) return { answer: "Preferences are unavailable right now, please check the Overview page." };
    const rows = (all.data.preferences ?? []).filter((p) => groups.includes(p.category) && p.record_status !== "superseded");
    if (!rows.length) return { answer: `${c.name}'s records don't say. Ask the family, and I can add their answer to the notes.` };
    const label = { communication: "How " + c.name + " communicates", comfort: "What helps", distress: "What upsets " + (c.name) };
    const parts = groups.map((g) => [g, rows.filter((p) => p.category === g)]).filter(([, l]) => l.length);
    return {
      answer: parts.map(([g, l]) => `**${label[g]}**\n${l.map((p) => `- ${esc(p.item)}${srcNote(p)}`).join("\n")}`).join("\n\n"),
      citations: cites(rows.slice(0, 8)),
      card: makeCard({
        answer: `${parts.map(([g]) => label[g]).join(" and ")}, from ${c.name}'s records.`,
        evidence: parts.flatMap(([, l]) => l.map((p) => evidence(p.item, p.citations ?? []))),
        method: `Your question is about ${groups.join(" and ")}, so I read those parts of ${c.name}'s profile.`,
      }),
    };
  }
  const foodPreference = /\bfood|eat|meal\b|\bsnacks?\b.*\b(?:like|enjoy|prefer)\b/.test(c.q);
  const cat = /\bdislike|doesn'?t like|hate/.test(c.q) ? "food_dislike" : foodPreference ? "food_like" : /\broutine|time\b/.test(c.q) ? "routine" : undefined;
  const r = await c.call("get_patient_preferences", cat ? { category: cat } : {});
  if (!r.ok) return { answer: "Preferences are unavailable right now, please check the Overview page." };
  const list = r.data.preferences ?? [];
  if (!list.length) return { answer: `No ${cat ? cat.replace("_", " ") + " " : ""}preferences are recorded for ${c.name} yet.` };
  return {
    answer: `${c.name}'s recorded preferences:\n${list
      .slice(0, 15)
      .map((p) => `- ${p.category.replace("_", " ")}: **${esc(p.item)}**${p.time_of_day ? ` at ${p.time_of_day}` : ""}${p.details ? ` — ${esc(p.details)}` : ""}${srcNote(p)}`)
      .join("\n")}`,
    citations: cites(list.slice(0, 15)),
    card: makeCard({
      answer: `${list.length} ${cat ? cat.replace("_", " ") + " " : ""}preference${list.length === 1 ? "" : "s"} recorded for ${c.name}.`,
      evidence: list.slice(0, 15).map((p) => evidence(`${p.category.replace("_", " ")}: ${p.item}${p.time_of_day ? ` at ${p.time_of_day}` : ""}${p.details ? `. ${p.details}` : ""}`, p.citations ?? [])),
      method: `Read ${c.name}'s recorded preferences${cat ? ` (${cat.replace("_", " ")})` : ""}.`,
    }),
  };
}

// Exported for tests.
export const _internal = { pickIntent, pickByName };
