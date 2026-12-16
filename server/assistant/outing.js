// A conversation can point at an activity, but only today's live records can say what fits.
import { clock } from "../scheduling/delay.js";
import { addMinutesLocal, normalizeText } from "../lib/util.js";
import { taskCites } from "./task-sources.js";
import { proposalStatuses } from "./plan-status.js";

export function recentOuting(history) {
  const last = history
    .slice(-12)
    .reverse()
    .find(
      (m) =>
        m.role === "assistant" &&
        (m.display?.alternatives?.task_id || m.display?.frame?.slots?.outing || m.display?.frame?.intent === "person_unavailable"),
    );
  const prior = last?.display?.frame?.slots?.outing;
  if (prior?.topic === "correction") return null;
  const offer = last?.display?.alternatives;
  return offer ? { taskId: offer.task_id, optionId: offer.option_id ?? prior?.optionId } : prior;
}

export function activityContext(history, text) {
  const q = normalizeText(text).replace(/centre/g, "center");
  const last = recentOuting(history);
  if (!last || /\b(tomorrow|yesterday|next week|another day)\b/.test(q)) return null;
  const { taskId, optionId } = last;
  if (last.topic === "hypothetical") {
    return /^(?:(?:can|could) you )?(?:show|repeat|list) (?:me )?(?:the |those )?(?:two )?(?:choices|options)(?: again)?[?.!]*$/.test(q)
      ? { taskId, topic: "hypothetical" } : null;
  }
  if (
    /\b(?:coming after all|can (?:still )?make it after all|back on|coming again|didn.t (?:actually )?cancel|can come after all)\b/.test(q)
  )
    return { taskId, topic: "correction" };
  if (
    /\b(?:has|did|is|was)\b.*\b(?:plan|calendar|anything|it|that|change|swap)\b.*\b(?:chang\w*|sav\w*|updat\w*|confirm\w*|go through|happen\w*)\b|\b(?:what.s on the calendar now|is (?:the )?park still on|what did we decide|did that work)\b/.test(
      q,
    )
  )
    return { taskId, topic: "status" };
  if (/\b(?:back|return|home)\b/.test(q) && /\b(?:what time|when|deadline|how late|by what|need to be|have to be|how long)\b/.test(q))
    return { taskId, topic: "return" };
  if (optionId && /\b(?:that (?:one|option|choice)|this option|does it fit|why (?:that|it))\b/.test(q))
    return { taskId, topic: "reason", optionId };
  if (
    /\b(?:does|did|has|was) (?:mom|mum|my mom) (?:know|see|hear|notified|been notified|get|receive|read)\b|\b(?:tell|notify|alert) (?:mom|mum)\?/.test(
      q,
    )
  )
    return { taskId, topic: "notification" };
  if (
    /^(?:and |but )?(?:what about|how about|does (?:that|this) (?:affect|change)|will (?:that|this) (?:affect|change)) (?:his |her )?dinner\b/.test(
      q,
    )
  )
    return { taskId, topic: "dinner" };
  if (
    /\b(?:art|arts|library|museum|park|center|home|rest|trip|walk|there|option|choice|venue|far)\b/.test(q) &&
    /\b(?:why (?:not|can't|cant|won't|didn't|isn't)|why was|ruled out|too far|how far|how long (?:would|is|does)|(?:can|could|should|couldn.t) we (?:still )?(?:go|make it|visit|try|do)|(?:what|how) about (?:the )?(?:arts?|library|museum))\b/.test(
      q,
    )
  )
    return { taskId, topic: "reason" };
  if (
    /\b(?:he|she|they|[a-z]+) (?:picked|chose|selected|wants|would like)\b|^(?:let'?s (?:do|pick)|i (?:choose|pick)|go with|art at home|rest instead)\b/.test(
      q,
    )
  ) {
    if (/\b(?:art|draw|drawing|rest|break|library|neither|none|museum|painting)\b/.test(q)) return { taskId, topic: "choice" };
  }
  if (
    /\b(?:what (?:else |still )?(?:fits|works|can we do|could we do)|other options|show (?:me |him |her )?(?:the )?(?:two )?(?:choices|options)|what are (?:the |our )?options|step.free|wheelchair access)\b/.test(
      q,
    )
  )
    return { taskId, topic: "options" };
  return null;
}

export function currentChange(db, patientId, task) {
  const day = task.start_at.slice(0, 10);
  return proposalStatuses(db, patientId, { from: day, to: day }).find(
    (p) => ["applied", "pending"].includes(p.status) && p.replaces.some((r) => r.id === task.id),
  );
}

export function activityStatus(c, task) {
  const p = currentChange(c.db, c.patientId, task);
  const added = p?.adds[0];
  if (p?.status === "pending" && task.status === "scheduled")
    return `${added ? added.title + " instead of " + task.title : "Skipping " + task.title} is waiting for review. The calendar hasn't changed.`;
  if (p?.status === "applied" && added && task.status === "cancelled") {
    const current = c.db
      .prepare("SELECT status FROM tasks WHERE patient_id=? AND title=? AND start_at=? ORDER BY created_at DESC LIMIT 1")
      .get(c.patientId, added.title, added.start_at);
    return `${task.title} was replaced with ${added.title} at ${clock(added.start_at)}.${current && current.status !== "scheduled" ? " The replacement is marked " + current.status + "." : ""}`;
  }
  if (task.status !== "scheduled")
    return `${task.title} at ${clock(task.start_at)} is already marked ${task.status.replaceAll("_", " ")}. There’s no new change to make.`;
  if (addMinutesLocal(task.start_at, task.duration_minutes) <= c.now.local)
    return `The planned time for ${task.title} has passed. I can’t tell whether it happened. Would you like to record an update?`;
  return null;
}

export function optionLines(a, name) {
  const home = a.options.filter((o) => o.kind !== "venue").map((o) => o.short_label.toLowerCase());
  const fixed = a.window.commitments.find((t) => t.category === "meal") ?? a.window.commitments[0];
  const reason = fixed
    ? ` before ${fixed.category === "medication" ? "the medicine reminder" : fixed.title} at ${clock(fixed.start_at)}`
    : "";
  return [
    `Home by ${clock(a.window.home_by)}${reason}.${a.needs.step_free.required ? " Step-free access is required." : ""}`,
    home.length ? `Offer ${name} ${home.join(" or ")}. Who can stay with ${name}?` : "Check coverage before choosing an alternative.",
  ];
}

function notificationStatus(c, task) {
  const recipient = c.db
    .prepare(
      `SELECT cp.caregiver_id FROM caregiver_patients cp WHERE cp.patient_id=? AND lower(cp.relationship) IN ('mom','mum','mother') AND cp.role='parent' LIMIT 1`,
    )
    .get(c.patientId);
  if (!recipient) return "I can’t confirm who should receive that update. Check Family access.";
  const event = c.db
    .prepare(
      `SELECT r.status FROM schedule_change_events e LEFT JOIN family_change_recipients r
    ON r.event_id=e.id AND r.caregiver_id=? WHERE e.patient_id=? AND EXISTS
    (SELECT 1 FROM json_each(e.changes_json) x WHERE json_extract(x.value,'$.task_id')=?) ORDER BY e.occurred_at DESC LIMIT 1`,
    )
    .get(recipient.caregiver_id, c.patientId, task.id);
  if (event?.status === "sent") return "A notification for Mom is in the app. I can’t confirm she’s seen it.";
  if (event?.status === "held") return "Mom’s update is queued. I can’t confirm she’s seen it.";
  return "I can’t confirm Mom was notified about this. Your conversation is private. She can see shared changes on the family calendar.";
}

export async function followUp(c) {
  const { taskId, topic } = c.frame.slots.outing;
  const task = c.db.prepare("SELECT * FROM tasks WHERE id=? AND patient_id=?").get(taskId, c.patientId);
  if (!task) return { answer: "That activity is no longer available. Which plan should I check?" };
  const citations = taskCites(c, task);
  const reply = (lead, lines = [], extra = {}) => ({
    answer: [lead, ...lines].join("\n"),
    brief: { lead, lines, rest: "" },
    citations,
    ...extra,
  });
  if (topic === "notification") return reply(notificationStatus(c, task), [], { citations: [] });
  if (topic === "dinner") {
    const dinner = c.db
      .prepare(
        "SELECT * FROM tasks WHERE patient_id=? AND start_at LIKE ? AND category='meal' AND lower(title) LIKE '%dinner%' AND status='scheduled' ORDER BY start_at LIMIT 1",
      )
      .get(c.patientId, task.start_at.slice(0, 10) + "%");
    return reply(
      dinner
        ? `${dinner.title} is on the calendar at ${clock(dinner.start_at)}. That’s the current scheduled time.`
        : "I don’t see a scheduled dinner that day. Check the family calendar.",
      [],
      { citations: dinner ? taskCites(c, dinner) : [] },
    );
  }
  const status = activityStatus(c, task);
  if (status) return reply(status);
  if (topic === "status" || topic === "correction")
    return reply(task.title + " is still on the calendar at " + clock(task.start_at) + ".", [
      topic === "correction"
        ? "The calendar is unchanged. Please confirm who’s covering the visit."
        : "No change has been saved for this activity.",
    ]);
  const checked = await c.call("find_alternatives", { task_id: task.id });
  if (!checked.ok) return reply("I couldn’t recheck the choices. The calendar is unchanged. Please try again.");
  const a = checked.data;
  if (topic === "hypothetical")
    return reply("These are backup choices only. The calendar is unchanged.", optionLines(a, c.name));
  if (topic === "return") {
    const [deadline, coverage] = optionLines(a, c.name);
    return reply(deadline, [coverage], { alternatives: { task_id: task.id, title: task.title } });
  }
  const q = normalizeText(c.text).replace(/centre/g, "center");
  const words =
    q
      .match(/[a-z]{3,}/g)
      ?.filter(
        (w) =>
          ![
            "the",
            "for",
            "why",
            "not",
            "can",
            "about",
            "how",
            "this",
            "what",
            "time",
            "she",
            "picked",
            "chose",
            "does",
            "would",
            "could",
            "did",
            "with",
            "want",
            "from",
            "will",
            "that",
            "now",
            "instead",
            "today",
            "there",
            "was",
            "let",
          ].includes(w),
      ) ?? [];
  const score = (o) =>
    c.frame.slots.outing.optionId
      ? Number(o.id === c.frame.slots.outing.optionId)
      : words.filter((w) =>
          normalizeText(o.title + " " + o.short_label)
            .split(/\W+/)
            .includes(w),
        ).length;
  const alternatives = { task_id: task.id, title: task.title };
  if (topic === "choice" && /\b(neither|none)\b/.test(q)) return reply("Neither is fine. The calendar is unchanged.");
  if (topic !== "options") {
    const ranked = [...a.excluded, ...a.options]
      .map((o) => ({ o, score: score(o) + (topic === "choice" && !o.reason && score(o) ? 0.5 : 0) }))
      .filter((x) => x.score)
      .sort((x, y) => y.score - x.score);
    const best = ranked[0];
    if (best && best.score === ranked[1]?.score) {
      // Ambiguous venues can have different hours and access needs. Show real
      // matches, including exclusions, and leave the decision with the caregiver.
      const ties = ranked.filter((x) => x.score === best.score).map((x) => x.o);
      const examples = ties.slice(0, 2).map((o) => o.title + " — " + (o.reason || "fits the time available."));
      return reply("Which of these places did you mean?", examples, { alternatives });
    }
    if (!best) return reply("Which option do you mean?", [a.options.map((o) => o.short_label).join(" · ")], { alternatives });
    const o = best.o;
    if (o.reason) return reply(o.title + " isn’t an available option.", [o.reason], { alternatives });
    if (topic === "choice") {
      const byChild = new RegExp("^(?:he|she|they|" + normalizeText(c.name).replace(/[^a-z]/g, "") + ") (?:picked|chose|selected)\\b").test(
        q,
      );
      return reply(
        `${o.title} can replace ${task.title} at ${clock(a.window.start)}.`,
        [
          a.can_confirm
            ? "Check coverage and confirm below to update the calendar."
            : "Review the choice below to prepare a proposal. Nothing has changed yet.",
        ],
        { alternatives: { ...alternatives, option_id: o.id, by_child: byChild } },
      );
    }
    return reply(
      `${o.title} fits the time available.`,
      [o.checks.find((k) => k.key === "home_in_time")?.detail ?? o.description, ...o.confirm.slice(0, 1)],
      { alternatives },
    );
  }
  return reply(`Here’s what fits instead of ${task.title}.`, optionLines(a, c.name), { alternatives });
}
