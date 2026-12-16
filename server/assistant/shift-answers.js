// Deterministic answers for the shift questions a family helper actually asks: what's next / what
// needs me, it ran late, who is this person, someone can't come, an observation, and the polite
// replies for "outside what I do" and "I couldn't read that". Every fact comes from a tool or a
// record with its source; nothing is clinical advice.
import { matchesDestination, mentionsHelper, tripDestination } from "./availability.js";
import { taskCites } from "./task-sources.js";
import { activityStatus, optionLines } from "./outing.js";
import { plainAll } from "../db/connection.js";
import { normalizeText, addDays } from "../lib/util.js";
import { describeDelayPlan, clock } from "../scheduling/delay.js";
import { makeCard, evidence } from "./card.js";

const esc = (s) => String(s ?? "").replace(/[*_`[\]]/g, (c) => `\\${c}`);
const srcOf = (cites = []) => {
  const c = cites.find((x) => x.document_id) ?? cites[0];
  if (!c) return "";
  if (!c.document_id) return " _(caregiver log)_";
  return ` _(${esc(c.document_title || c.filename || "document")}${c.page ? `, p. ${c.page}` : ""})_`;
};
const tel = (p) => (p ? `[${esc(p)}](tel:${String(p).replace(/[^\d+]/g, "")})` : "no phone on file");
const dayLabel = (date, today) => (date === today ? "today" : date === addDays(today, 1) ? "tomorrow" : new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }));

/** People the patient's records name: emergency contacts, family and providers. */
export function peopleOf(db, patientId) {
  const contacts = plainAll(
    db.prepare("SELECT id, name, relationship, phone, alt_phone, notes, 'contact' AS kind FROM emergency_contacts WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict')").all(patientId),
  );
  const providers = plainAll(db.prepare("SELECT id, name, role AS relationship, phone, NULL AS alt_phone, organization AS notes, 'provider' AS kind FROM providers WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict')").all(patientId));
  const seen = new Set();
  return [...contacts, ...providers].filter((p) => p.name && !seen.has(normalizeText(p.name)) && seen.add(normalizeText(p.name)));
}

// ---------------------------------------------------------------- what's next / what needs me
export async function nextAnswer(c) {
  const r = await c.call("get_shift", {});
  if (!r.ok) return { answer: "Today's plan is unavailable right now, please check the Schedule page." };
  const s = r.data;
  const lines = [];
  const current = s.next.filter((t) => t.start_at <= s.now);
  const later = s.next.filter((t) => t.start_at > s.now);
  if (current.length) lines.push(`**Now:** ${current.map((t) => `${esc(t.title)} (until ${clock(t.end_at)})`).join(", ")}`);
  if (later.length) {
    const [n, ...rest] = later;
    lines.push(`**Next:** ${clock(n.start_at)} ${esc(n.title)}${n.fixed ? " · fixed time" : ""}${srcOf(n.citations)}`);
    if (rest.length) lines.push(`Then: ${rest.map((t) => `${clock(t.start_at)} ${esc(t.title)}`).join(" · ")}`);
  } else if (!current.length) {
    const tomorrow = addDays(c.now.date, 1);
    const first = c.db.prepare("SELECT title, start_at FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND category != 'break' AND start_at >= ? AND start_at < ? ORDER BY start_at LIMIT 1").get(c.patientId, `${tomorrow}T00:00`, `${tomorrow}T23:59`);
    lines.push(`Nothing else is planned for ${c.name}${s.window ? " in your shift" : " today"}.${first && !s.window ? ` Tomorrow starts at ${clock(first.start_at)} with ${esc(first.title)}.` : ""}`);
  }
  for (const d of s.deadlines) lines.push(`Must be done by ${clock(d.by)}: ${esc(d.title)}.`);
  const needs = [];
  if (s.needs_you.approvals) needs.push(`${s.needs_you.approvals} change${s.needs_you.approvals === 1 ? "" : "s"} to approve`);
  if (s.needs_you.not_done.length) needs.push(`${s.needs_you.not_done.length} not marked done yet (${s.needs_you.not_done.slice(0, 3).map((t) => esc(t.title)).join(", ")})`);
  if (s.needs_you.clashes.length) needs.push(`${s.needs_you.clashes.length} schedule clash${s.needs_you.clashes.length === 1 ? "" : "es"}`);
  lines.push(needs.length ? `**Needs you:** ${needs.join(" · ")}` : "**Needs you:** nothing right now.");
  if (s.window) lines.push(`_Your shift: ${clock(s.window.start)}–${clock(s.window.end)}._`);
  return {
    answer: lines.join("\n\n"),
    voice: later.length ? `Next: ${later[0].title} at ${clock(later[0].start_at)}.${needs.length ? ` Needs you: ${needs.join(", ")}.` : ""}` : "Nothing else is planned right now.",
    citations: (later[0]?.citations || []).slice(0, 2),
    // "and after that?" / "why?" refer to the task named as next.
    ...(later[0] ? { frameSlots: { task: later[0] } } : {}),
    card: makeCard({
      answer: later.length ? `Next up is ${later[0].title} at ${clock(later[0].start_at)}${later[0].fixed ? ", and that time is fixed" : ""}.` : current.length ? `Right now it's ${current[0].title}.` : "Nothing else is planned right now.",
      evidence: [...current.map((t) => evidence(`Now: ${t.title} (until ${clock(t.end_at)})`, t.citations || [])), ...later.map((t) => evidence(`${clock(t.start_at)} ${t.title}${t.fixed ? " · fixed time" : ""}`, t.citations || [])), ...s.deadlines.map((d) => evidence(`Must be done by ${clock(d.by)}: ${d.title}`, d.citations || []))],
      method: `Read today's plan${s.window ? ` for your shift (${clock(s.window.start)}–${clock(s.window.end)})` : ""}.`,
      more: needs.length ? `**Needs you:** ${needs.join(" · ")}` : null,
    }),
  };
}

// ---------------------------------------------------------------- it ran late
export async function delayAnswer(c) {
  const s = c.frame.slots || {};
  const input = {};
  if (s.task?.id) input.task_id = s.task.id;
  if (s.actual_clock) input.actual_end = `${(s.task?.start_at || c.now.local).slice(0, 10)}T${s.actual_clock}`;
  else if (s.delay_minutes) input.delay_minutes = s.delay_minutes;
  const r = await c.call("plan_after_delay", input);
  if (!r.ok) return { answer: `I couldn't work that out: ${esc(r.error?.message ?? "unavailable, please check")}. Nothing was changed.` };
  const d = r.data;
  const frameTask = d.delayed_task ? { id: d.delayed_task.id, title: d.delayed_task.title, start_at: d.delayed_task.start_at } : null;
  const pending = d.status === "needs_delay" ? { kind: "delay", task: frameTask } : d.status === "needs_task" ? { kind: "delay_task", delay_minutes: s.delay_minutes ?? null, candidates: d.candidates } : null;
  return {
    answer: describeDelayPlan(d, c.name),
    voice: d.next_fixed ? `Next fixed: ${d.next_fixed.title} at ${clock(d.next_fixed.start_at)}. ${d.open_minutes} minutes open. ${d.decision ? d.decision.question : "Approve the change on screen."}` : describeDelayPlan(d).replace(/\*\*/g, ""),
    citations: d.next_fixed?.citations || [],
    decision: d.decision || null,
    frameSlots: { task: frameTask, delay_minutes: d.delayed_task?.delay_minutes },
    pending,
  };
}

// ---------------------------------------------------------------- people
function personCites(c, person) {
  if (!person) return [];
  const table = person.kind === "provider" ? "providers" : "emergency_contacts";
  return plainAll(
    c.db
      .prepare(
        `SELECT sc.id AS citation_id, sc.document_id, d.original_filename AS filename, d.title AS document_title, sc.page_number AS page, sc.quote, sc.verified
         FROM fact_sources fs JOIN source_citations sc ON sc.id = fs.citation_id LEFT JOIN documents d ON d.id = sc.document_id
         WHERE fs.fact_table = ? AND fs.fact_id = ? ORDER BY sc.verified DESC, sc.page_number LIMIT 2`,
      )
      .all(table, person.id),
  ).map((x) => ({ ...x, verified: Boolean(x.verified), url: x.document_id ? `/documents/${x.document_id}?page=${x.page ?? 1}` : null }));
}

/**
 * Tasks whose documented requirement names this person ("…while Ruth Okafor visits her"). The link
 * exists only when a source says so; a name alone in a contact list links nothing.
 */
export function tasksDependingOn(c, person, { from, days = 7, allStates = false } = {}) {
  const namesHelper = mentionsHelper(person, peopleOf(c.db, c.patientId));
  const reqs = plainAll(c.db.prepare("SELECT id, title, description, instructions, constraint_basis FROM care_requirements WHERE patient_id = ? AND active = 1").all(c.patientId));
  const linked = reqs
    .map((r) => {
      const text = `${r.title ?? ""}. ${r.description ?? ""} ${r.instructions ?? ""} ${r.constraint_basis ?? ""}`;
      if (!namesHelper(text)) return null;
      const sentence = text.slice((r.title ?? "").length + 2).split(/(?<=[.!?])\s+/).find(namesHelper) || text;
      return { requirement: r, quote: sentence.trim() };
    })
    .filter(Boolean);
  const byId = new Map(linked.map(l => [l.requirement.id,l.quote]));
  const rows = plainAll(c.db.prepare(
    "SELECT * FROM tasks WHERE patient_id=? AND (? OR status='scheduled') AND start_at>=? AND start_at<? ORDER BY start_at",
  ).all(c.patientId, Number(allStates), from, addDays(from.slice(0,10),days)+"T00:00"));
  // A manually scheduled item can name the helper without a derived requirement.
  return rows.flatMap(task => {
    const named = namesHelper(task.title);
    const quote = byId.get(task.requirement_id) || (named ? task.title : null);
    return quote ? [{ task, quote }] : [];
  });
}

/** Next occurrence per requirement (a weekly errand shows once, not every week). */
export function firstPerRequirement(deps) {
  const seen = new Set();
  return deps.filter((d) => !seen.has(d.task.requirement_id ?? d.task.id) && seen.add(d.task.requirement_id ?? d.task.id));
}

export async function whoIsAnswer(c) {
  const p = c.frame.slots.person;
  if (!p) return { answer: `I don't see that person in ${c.name}'s records. Check the contacts on the Overview page.` };
  const cites = personCites(c, p);
  const deps = firstPerRequirement(tasksDependingOn(c, p, { from: c.now.local, days: 14 }));
  const lines = [`**${esc(p.name)}**${p.relationship ? `, ${esc(p.relationship)}` : ""}: ${tel(p.phone)}${p.alt_phone ? `, alt. ${tel(p.alt_phone)}` : ""}${srcOf(cites)}`];
  if (deps.length) lines.push(`In the plan: ${deps.slice(0, 3).map((d) => `${esc(d.task.title)} (${dayLabel(d.task.start_at.slice(0, 10), c.now.date)} ${clock(d.task.start_at)}): "${esc(d.quote)}"`).join("; ")}`);
  const card = makeCard({
    answer: `${p.name}${p.relationship ? ` is ${c.name}'s ${p.relationship}` : ""}${p.phone ? `: ${p.phone}` : ""}.`,
    evidence: [evidence(`${p.name}${p.relationship ? ` (${p.relationship})` : ""}: ${p.phone ?? "no phone on file"}`, cites), ...deps.slice(0, 3).map((d) => evidence(`${d.task.title} (${dayLabel(d.task.start_at.slice(0, 10), c.now.date)} ${clock(d.task.start_at)}): ${d.quote}`, []))],
    method: `Found ${p.name} in ${c.name}'s ${p.kind === "provider" ? "providers" : "contacts"}${deps.length ? ", and the plan items that name them" : ""}.`,
  });
  return { answer: lines.join("\n\n"), citations: cites, card };
}

const OUTING = /\b(park|walk|outing|playground|swim\w*|pool|library|museum|recreation|companionship)\b/i;

/** Short, sourced summary of find_alternatives for the chat; the full board is the ChoiceCards view. */
export function describeAlternatives(a, name) {
  const t = (x) => (x ? clock(x) : null);
  const lines = [`**What ${esc(name)} could do instead** (${t(a.window.start)}, home by ${t(a.window.home_by)}):`];
  for (const o of a.options.slice(0, 4)) {
    const when = o.kind === "venue" && o.leave_by ? ` Leave by ${t(o.leave_by)}, home by ${t(o.home_by)}.` : "";
    const checks = o.checks.slice(0, 3).map((k) => k.label).join(" · ");
    lines.push(`- ${o.emoji} **${esc(o.title)}**${checks ? `: ${esc(checks)}` : ""}.${when}${o.confirm?.length ? ` _You confirm: ${esc(o.confirm[0])}_` : ""}`);
  }
  if (a.excluded.length) lines.push(`Checked and left out: ${a.excluded.slice(0, 4).map((x) => `${esc(x.short_label || x.title)} (${esc(x.reason)})`).join("; ")}${a.excluded.length > 4 ? `; and ${a.excluded.length - 4} more` : ""}.`);
  if (a.mbta?.message) lines.push(`_Transit: ${esc(a.mbta.message)}_`);
  if (a.choice_prompt?.short) lines.push(`**Let ${esc(name)} choose:** ${esc(a.choice_prompt.short)}`);
  return lines.join("\n");
}

/** The two picture cards find_alternatives chose, in order, with the picture and label the child sees. */
export function pictureChoices(a) {
  return (a.child_choices ?? []).map((id) => a.options.find((o) => o.id === id)).filter(Boolean)
    .map((o) => ({ id: o.id, kind: o.kind, label: o.short_label, emoji: o.emoji }));
}

/** Brief lines for the picture choice: what to offer, and how the family says to offer it. */
export function pictureLines(a, name) {
  const pair = pictureChoices(a);
  if (pair.length < 2) return optionLines(a, name);
  const how = a.choice_prompt?.from_profile?.length ? ` ${a.choice_prompt.short} _(profile)_` : "";
  // The constraint first (home by when, and why; step-free), then the two pictures and how to offer them.
  const [deadline] = optionLines(a, name);
  return [
    deadline,
    `Let ${esc(name)} choose with pictures: ${pair.map((o) => `${o.emoji} **${esc(o.label)}**`).join(" or ")}.${how}`,
  ];
}

export async function personUnavailableAnswer(c) {
  const p = c.frame.slots.person;
  if (!p && c.frame.slots.ambiguous_person) return { answer: "Which person do you mean? Please give their full name. The calendar is unchanged." };
  if (!p && c.frame.slots.multiple) return { answer: "Let’s check one person at a time. Whose plans should I check first? The calendar is unchanged." };
  if (!p && c.frame.slots.disruption) {
    const day = c.frame.slots.date || c.now.date;
    const trips = plainAll(c.db.prepare("SELECT * FROM tasks WHERE patient_id=? AND status='scheduled' AND start_at LIKE ? ORDER BY start_at")
      .all(c.patientId, day + "%")).filter(t => OUTING.test(t.title + " " + t.category) && !activityStatus(c,t));
    const words = normalizeText(c.text).split(/[^\p{L}\p{N}]+/u);
    const named = trips.filter(t => normalizeText(t.title).split(/[^\p{L}\p{N}]+/u)
      .some(w => w.length >= 3 && !["the","with","and","for","from","visit"].includes(w) && words.includes(w)));
    if (named.length === 1) {
      const trip = named[0];
      const alt = await c.call("find_alternatives", { task_id: trip.id });
      const lead = "If " + esc(trip.title) + " at " + clock(trip.start_at) + " falls through, the calendar stays unchanged until you decide.";
      const lines = alt.ok ? optionLines(alt.data, c.name) : ["Who was helping with the activity? I can check what depends on them."];
      return { answer: [lead,...lines].join("\n"), brief: {lead,lines,rest:""}, citations: taskCites(c,trip) };
    }
    const lead = "Which activity is affected? The calendar is unchanged.";
    const lines = trips.slice(0,3).map(t => clock(t.start_at) + " · " + esc(t.title));
    lines.push("Tell me who was helping so I can check the plan and other options.");
    return { answer: [lead,...lines].join("\n"), brief: {lead,lines,rest:""}, citations: trips.slice(0,3).flatMap(t=>taskCites(c,t)) };
  }
  if (!p && c.frame.slots.unnamed_person) return { answer: "Who do you mean? Tell me their name and I'll check what depends on them. The calendar is unchanged." };
  if (!p) return { answer: `Who can't come? I don't see that name in ${c.name}'s records.` };
  const statement = c.text.toLowerCase().replace(/’/g, "'");
  // "Not" only counts when it negates the cancellation itself: "she's not sick, just busy" is still a cancellation.
  if (/\b(?:didn'?t|hasn'?t|hadn'?t|isn'?t|wasn'?t|won'?t|don'?t|never|not)\s+(?:actually |really |going to |be )?(?:cancel\w*|unavailable|drop\w* out)\b|\b(?:still coming|can still come|will still come)\b/.test(statement))
    return { answer: "I haven’t treated that as a cancellation. The calendar is unchanged." };
  // A polite "could we…" or "maybe…" next to a real cancellation isn't a what-if; only a what-if
  // clause about this person, or "Ruth might/may…", is.
  const who = p.name.split(" ")[0].toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hypo = (s) => new RegExp(`^(?:what if|if|suppose|assuming)\\b|\\b(?:what if|if|suppose|assuming)\\b[^,.?!]*\\b(?:${who}|she|he|they)\\b|\\b(?:${who}|she|he|they)\\s+(?:might|may)\\b`).test(s);
  // "Ruth can't come. What if she cancels?": a plain statement that she can't come is the cancellation,
  // whatever question follows it.
  const affirmed = statement
    .split(/(?<=[.?!])\s+/)
    .some((s) => !/\?\s*$/.test(s) && !hypo(s) && /\b(?:can'?t|cannot|won'?t|isn'?t|is not|not|unable to)\s+(?:come|coming|make it)\b|\bcancel(?:s|l?ed)\b|\bcalled in sick\b|\bdropped out\b/.test(s));
  const hypothetical = !affirmed && hypo(statement);
  if (!affirmed && !hypothetical && new RegExp(`^(?:did|has|is|will|can)\\s+${who}\\b|\\b(?:cancel\\w*|come|available)\\s*\\?$`).test(statement))
    return { answer: "I can’t confirm a cancellation. Please check with the person first. The calendar is unchanged." };
  const day = c.frame.slots.date || c.now.date;
  const from = day === c.now.date ? c.now.local : `${day}T00:00`;
  const linked = tasksDependingOn(c, p, { from: `${day}T00:00`, days: 1, allStates: true });
  const destination = tripDestination(c.text);
  const dayTasks = linked.filter(d => matchesDestination(destination, d.task));
  if (destination.length && linked.length && !dayTasks.length) {
    const lead = "I couldn’t match that destination to " + esc(p.name) + "’s plans. The calendar is unchanged.";
    const lines = ["Did you mean " + linked.map(d => esc(d.task.title) + " at " + clock(d.task.start_at)).join(" or ") + "?"];
    return { answer: [lead, ...lines].join("\n"), brief: {lead, lines, rest: ""}, citations: linked.flatMap(d=>taskCites(c,d.task)) };
  }
  const onDay = dayTasks.filter(d => !activityStatus(c, d.task));
  if (!onDay.length && dayTasks.length) {
    const lead = activityStatus(c, dayTasks.at(-1).task);
    return { answer: lead, brief: { lead, lines: [], rest: "" }, citations: taskCites(c, dayTasks.at(-1).task) };
  }
  const later = onDay.length ? [] : tasksDependingOn(c, p, { from, days: 8 });
  const label = dayLabel(day, c.now.date);
  if (onDay.length) {
    const list = onDay.map((d) => `- **${clock(d.task.start_at)} ${esc(d.task.title)}**: the plan says "${esc(d.quote)}"`).join("\n");
    const ids = onDay.map((d) => d.task.id);
    // Adapt: when an outing falls through, look for things the child can do instead (same free time,
    // access needs from the profile, opening hours, rolling time, MBTA status) and let the child choose.
    const outing = onDay.find((d) => OUTING.test(`${d.task.title} ${d.task.category}`));
    // The adult who was taking them can't come, so the picture choices are things to do at home.
    const alt = outing ? await c.call("find_alternatives", { task_id: outing.task.id, escort_unavailable: !hypothetical }) : null;
    const altText = alt?.ok ? describeAlternatives(alt.data, c.name) : "";
    const first = p.name.split(" ")[0];
    if (hypothetical) return {
      ...(alt?.ok ? { frameSlots: { outing: { taskId: outing.task.id, topic: "hypothetical" } } } : {}),
      citations: onDay.flatMap(d => taskCites(c, d.task)),
      answer: `If ${esc(first)} can’t come, these plans would need coverage:
${list}

The calendar is unchanged. No cancellation is confirmed.
${altText}`,
    };
    return {
      citations: onDay.flatMap(d => taskCites(c, d.task)),
      ...(alt?.ok ? { alternatives: { task_id: outing.task.id, title: outing.task.title, escort_unavailable: true, choices: pictureChoices(alt.data) } } : {}),
      brief: {
        lead: `Without ${esc(first)}, ${onDay.map((d) => `**${esc(d.task.title)}** at ${clock(d.task.start_at)}`).join(" and ")} can't go ahead as planned.`,
        lines: alt?.ok ? pictureLines(alt.data, c.name) : [outing ? "I couldn’t verify alternatives. Please try again." : "Fixed times stay the same.", `Skip ${onDay.length === 1 ? "it" : "them"} ${label}, or keep ${onDay.length === 1 ? "it" : "them"} if someone else covers?`],
      },
      answer: `Without ${esc(p.name.split(" ")[0])}, here is what changes ${label}:\n${list}\n\nEverything else stays as planned, including fixed-time tasks and deadlines.${altText ? `\n\n${altText}` : ""}\n\n**One decision for you:** ${altText ? `pick something else with ${esc(c.name)} (below), skip ${onDay.length === 1 ? "it" : "them"}, or keep ${onDay.length === 1 ? "it" : "them"} if someone else can cover.` : `skip ${onDay.length === 1 ? "it" : "them"} ${label}, or keep ${onDay.length === 1 ? "it" : "them"} if someone else can cover?`}`,
      decision: { question: `Skip ${onDay.map((d) => d.task.title).join(" and ")} ${label}, or keep ${onDay.length === 1 ? "it" : "them"} if someone else covers?`, options: [{ label: `Skip ${label}`, tool: "skip_task", task_ids: ids, reason: `${p.name.split(" ")[0]} couldn't come` }, { label: "Someone else covers", tool: null, task_ids: ids }] },
    };
  }
  const nextNote = later.length ? ` The next thing that depends on ${esc(p.name.split(" ")[0])} is **${esc(later[0].task.title)}** on ${dayLabel(later[0].task.start_at.slice(0, 10), c.now.date)} at ${clock(later[0].task.start_at)} ("${esc(later[0].quote)}").` : "";
  const candidates = plainAll(
    c.db
      .prepare("SELECT id, title, start_at FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND start_at >= ? AND start_at < ? AND category IN ('errand','recreation','companionship','other','household') ORDER BY start_at LIMIT 3")
      .all(c.patientId, from, `${addDays(day, 1)}T00:00`),
  );
  return {
    brief: { lead: `I couldn’t find a confirmed activity for ${esc(p.name)} ${label}.`,
      lines: [`Which activity needs ${esc(p.name.split(" ")[0])}?`, ...(candidates.length ? [candidates.map(t => t.title).join(" · ")] : [])] },
    answer: `Nothing in ${c.name}'s plan for ${label} says it needs ${esc(p.name)}, so nothing changes automatically.${nextNote}\n\n**One question:** does anything ${label} depend on ${esc(p.name.split(" ")[0])}?${candidates.length ? `\n${candidates.map((t) => `- ${clock(t.start_at)} ${esc(t.title)}`).join("\n")}` : ""}\n\nTell me which one, or say "nothing".`,
    pending: { kind: "person_dependency", person: { id: p.id, name: p.name }, candidates: candidates.map((t) => ({ id: t.id, title: t.title, start_at: t.start_at })) },
  };
}

// ---------------------------------------------------------------- observations
const DISTRESS_CATS = ["comfort", "distress", "communication", "calming", "sensory", "behavior"];
// What a caregiver's word points to in the family's notes ("tired" -> rest, nap, sleep).
const CUES = {
  tired: ["rest", "nap", "sleep", "bed", "quiet", "tired"], sleepy: ["rest", "nap", "sleep", "bed"], exhausted: ["rest", "nap", "sleep"],
  upset: ["calm", "comfort", "upset", "distress", "music", "quiet", "headphone", "hug"], crying: ["calm", "comfort", "upset", "music", "headphone"], meltdown: ["calm", "quiet", "headphone", "space", "noise"],
  anxious: ["calm", "reassur", "comfort"], agitated: ["calm", "quiet", "noise", "space"], hungry: ["snack", "food", "eat"], pain: ["pain", "comfort", "position"],
  // Everyday mood words point to the same comfort and calming notes.
  grumpy: ["calm", "comfort", "upset", "tired", "headphone"], cranky: ["calm", "comfort", "upset", "tired", "headphone"], irritable: ["calm", "upset", "noise", "headphone"],
  frustrated: ["calm", "upset", "choice", "headphone"], angry: ["calm", "upset", "headphone", "noise"], scared: ["calm", "comfort", "reassur", "headphone"],
  restless: ["calm", "quiet", "rest"], bored: ["choice", "enjoy", "music", "favourite", "favorite"], overwhelmed: ["calm", "quiet", "noise", "headphone"],
};
// Behaviour toward someone ("he hit me"): point to what the family says calms him, and say plainly
// when the notes don't mention the behaviour itself.
const BEHAVIOUR = /\b(hit|hitting|kick\w*|bit|bite|biting|push\w*|pinch\w*|scratch\w*|slap\w*|punch\w*|threw|throw\w*)\b/i;
const BEHAVIOUR_CUES = ["calm", "upset", "headphone", "noise", "comfort", "distress"];
export async function observationAnswer(c) {
  const prefs = await c.call("get_patient_preferences", {});
  const all = prefs.ok ? (prefs.data.preferences || []).filter((p) => p.record_status === "active") : [];
  const words = normalizeText(c.text).split(/\W+/).filter((w) => w.length >= 4);
  const behaviour = c.text.match(BEHAVIOUR)?.[1]?.toLowerCase() ?? null;
  const cues = [...new Set([...words.flatMap((w) => CUES[w] || []), ...(behaviour ? BEHAVIOUR_CUES : [])])];
  const hits = (p) => cues.some((k) => normalizeText(`${p.item} ${p.details ?? ""}`).includes(k));
  const comfort = all.filter((p) => DISTRESS_CATS.some((k) => String(p.category).includes(k)));
  const relevant = [...new Map([...all.filter(hits), ...comfort.filter(hits), ...(cues.length ? [] : comfort)].map((p) => [p.id, p])).values()].slice(0, 3);
  const lines = [];
  const unnamed = behaviour && !all.some((p) => normalizeText(`${p.item} ${p.details ?? ""}`).includes(behaviour.slice(0, 3)));
  if (unnamed) lines.push(`${c.name}'s records don't mention "${esc(behaviour)}".`);
  if (relevant.length) lines.push(`What ${c.name}'s family and records say${unnamed ? " about calming down" : ""}:\n${relevant.map((p) => `- ${esc(p.item)}${p.details ? `. ${esc(p.details)}` : ""}${srcOf(p.citations)}`).join("\n")}`);
  else lines.push(`${c.name}'s records don't say what helps with this.`);
  // Health words get the medical-advice line. Tired or sleepy does too, unless the family's own notes
  // already say what tiredness looks like for this person and what to do ("when he is tired... offer
  // a rest"); then it's an everyday observation, not a health question.
  const tiredExplained = all.some((p) => /\b(?:tired|sleepy)\b/i.test(`${p.item} ${p.details ?? ""}`));
  const health = /\b(pain|hurt\w*|sick|fever|temperature|vomit\w*|threw up|rash|breath\w*|bleed\w*|swell\w*|injur\w*|medic\w*|seiz\w*|head|drowsy|weak|dizzy|not (?:him|her|them)self|unwell|off colou?r)\b/i.test(c.text);
  if (health || (/\b(?:tired|sleepy)\b/i.test(c.text) && !tiredExplained))
    lines.push(`I don't give medical advice. If you're worried about ${c.name}'s health, call the family; if it's an emergency, call 911.`);
  else lines.push(`If this doesn't settle, text the family.`);
  lines.push(`**Want me to add this to today's notes for the family?** Say yes or no.`);
  const said = words.filter((w) => CUES[w]).concat(behaviour ? [behaviour] : []);
  const card = makeCard({
    answer: relevant.length ? `What ${c.name}'s family and records say may help.` : `${c.name}'s records don't say what helps with this.`,
    evidence: relevant.map((p) => evidence(`${p.item}${p.details ? `. ${p.details}` : ""}`, p.citations || [])),
    method: said.length ? `Matched ${said.map((w) => `“${w}”`).join(", ")} to the family's notes on comfort and what upsets ${c.name}.` : `No specific word matched, so I showed the family's comfort notes.`,
    gaps: unnamed ? [behaviour] : [],
    more: lines.slice(-2).join("\n\n"),
  });
  return { answer: lines.join("\n\n"), citations: relevant.flatMap((p) => p.citations || []).slice(0, 4), card, pending: { kind: "log", text: c.text.replace(/[,;.]?\s*(?:so\s+)?(?:what|how)\s+(?:should|do|can|could)\s+(?:i|we)\b.*$/i, "").trim().slice(0, 1000) || c.text.slice(0, 1000) } };
}

// ---------------------------------------------------------------- polite edges
export function helpAnswer(name) {
  return {
    brief: { lead: `I'm Saathi, and I help you look after ${esc(name)} today.`, lines: [`Ask me what's next, who someone is, or what ${esc(name)} likes.`, `Try “Add reading at 8 PM” or “Move reading to 8:30 PM”. A parent reviews the change.`] },
    answer: `I'm Saathi. I help you look after ${name} today:\n- **What's next?** and what needs you right now\n- **"It ran 45 minutes late"**: what still fits before the next fixed time, for you to approve\n- **"Add reading at 8 PM for 20 minutes"** or **"Move reading to 8:30 PM"** for parent review\n- **Who is someone**, and what changes if they can't come\n- **What ${name} likes**, allergies, medicines and where each fact comes from\n- **"Log that she ate half her lunch"** so the family sees it\n\nI don't give medical advice. If you're the parent reviewing a draft, nothing changes until you approve it.`,
  };
}
export function outOfScopeAnswer(name) {
  return { dead_end: true, answer: `That's outside what I can help with. I only know ${name}'s plan and records. Try **What's next?**, **What does ${name} like?** or **It ran 30 minutes late**.` };
}
export function unclearAnswer(name, reason) {
  return reason === "unreadable"
    ? { dead_end: true, answer: `Sorry, I couldn't read that. You could ask **What's next?** or **Who is on ${name}'s contact list?**` }
    : { dead_end: true, answer: `I couldn't find that in ${name}'s records, and I won't guess. Try asking about today's plan, a person, a medicine or a preference, or open Documents to search the originals.` };
}
