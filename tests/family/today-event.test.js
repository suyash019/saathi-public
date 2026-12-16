import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.SAATHI_OFFLINE = "1";
const { timmy } = await import("./_timmy.js");
const { config } = await import("../../server/config.js");
const { setApiClientForTests } = await import("../../server/llm/provider.js");
const { todayRequest } = await import("../../server/assistant/today-event.js");

test("calendar ranges preserve both endpoints and ask again when times disagree", () => {
  for (const [text, start, minutes] of [
    ["Add music from 19:30 to 20:15", "19:30", 45],
    ["Add reading from 11:30 pm until midnight", "23:30", 30],
    ["Add drawing at 8 this evening for 15 minutes", "20:00", 15],
    ["Add drawing at 8 this morning for 15 minutes", "08:00", 15],
  ]) {
    const parsed = todayRequest(text);
    assert.equal(parsed.start, start, text);
    assert.equal(parsed.minutes, minutes, text);
  }
  for (const text of [
    "Add music from 8 pm to 7 pm",
    "Add music from 8 pm to 8:65 pm",
    "Add music from 8 pm to 9 pm for 30 minutes",
    "Add music at 7 am this evening",
    "Add music from 8 to 9 pm",
    "Shorten reading by 10 minutes",
  ]) assert.ok(todayRequest(text)?.error, text);
});

test("answer the time question and draft one activity around that same event", async t => {
  const { tasks, ask, decide } = await fixture(t);
  const original = tasks();
  const r = await ask("When is dinner? Fit in 20 minutes of reading after it.");
  assert.match(r.brief.lead, /Dinner.*6:00 PM.*6:45 PM.*7:05 PM/);
  assert.ok(r.citations.some(c => c.verified));
  assert.equal(r.proposals.length, 1);
  const [preview] = r.proposals;
  assert.equal(preview.status, "pending");
  assert.equal(preview.operations.length, 1);
  assert.equal(preview.operations[0].title, "reading");
  assert.equal(preview.operations[0].start_at, "2026-12-03T19:05");
  assert.deepEqual(tasks(), original);
  assert.equal((await decide(preview, false)).statusCode, 200);
  assert.deepEqual(tasks(), original);
  const before = await ask("What time is Lena’s call? Add 10 minutes of coloring before it.");
  assert.equal((before.brief.lead.match(/4:30 PM/g) ?? []).length, 1);
  assert.equal(before.proposals[0].operations[0].start_at, "2026-12-03T16:15");
  assert.deepEqual(tasks(), original);
  assert.equal((await decide(before.proposals[0])).statusCode, 200);
  assert.equal(tasks().filter(x => x.title === "coloring").length, 1);
});

test("a missing reference, hypothetical or empty window never produces an activity", async t => {
  const { tasks, ask } = await fixture(t);
  const before = tasks();
  for (const q of [
    "When is the concert? Add reading after it.",
    "When is dinner tomorrow? Add reading after it.",
    "When is dinner? What if we added drawing after it?",
    "When is dinner and can you fit in 10 minutes of drawing after it and before the park?",
  ]) {
    const r = await ask(q);
    assert.deepEqual(r.proposals, [], q);
    assert.deepEqual(tasks(), before);
  }
});

test("a request to shorten an activity must not make it longer", async t => {
  const { tasks, ask } = await fixture(t);
  const before = tasks();
  const reply = await ask("Shorten Park with Ruth to 65 minutes.");
  assert.equal(reply.proposals.length, 0);
  assert.match(reply.answer, /shorter/);
  assert.deepEqual(tasks(), before);
});

async function fixture(t, role = "parent") {
  const f = await timmy({ role });
  t.after(() => f.app.close());
  const tasks = () =>
    f.db.prepare("SELECT id,title,start_at,duration_minutes,status FROM tasks WHERE patient_id=? ORDER BY id").all(f.patientId);
  const decide = (p, accept = true) =>
    f.request("POST", "/api/patients/" + f.patientId + "/tools/" + (accept ? "apply" : "reject") + "_schedule_proposal", {
      proposal_id: p.id,
    });
  const draft = async (text) => {
    const before = tasks();
    const r = await f.ask(text);
    assert.deepEqual(tasks(), before, "draft must leave calendar unchanged");
    assert.equal(r.proposals.length, 1, r.answer);
    assert.equal(r.proposals[0].status, "pending");
    return r.proposals[0];
  };
  return { ...f, tasks, decide, draft };
}
test("create, move and resize the same activity, then decline a later move", async (t) => {
  const { draft, decide, tasks } = await fixture(t);
  const activity = () => tasks().find((x) => x.title === "Drawing");
  const p = await draft("Please add Drawing at 8 pm for 20 minutes");
  assert.equal(activity(), undefined);
  assert.equal((await decide(p)).statusCode, 200);
  const id = activity().id;
  assert.equal(activity().start_at, "2026-12-03T20:00");
  assert.equal(activity().duration_minutes, 20);
  const edit = await draft("Move Drawing to 20:35 for 25 minutes.");
  assert.deepEqual(
    edit.operations.map((o) => o.op),
    ["move", "resize"],
  );
  assert.equal((await decide(edit)).statusCode, 200);
  assert.equal(activity().id, id);
  assert.equal(activity().start_at, "2026-12-03T20:35");
  assert.equal(activity().duration_minutes, 25);
  const resize = await draft("Make Drawing 15 minutes");
  assert.equal((await decide(resize)).statusCode, 200);
  assert.equal(activity().duration_minutes, 15);
  const before = tasks();
  assert.equal((await decide(await draft("Move Drawing to 9 pm"), false)).statusCode, 200);
  assert.deepEqual(tasks(), before);
});
test("follow-ups replace the preceding draft before the activity reaches the calendar", async (t) => {
  const { ask, draft, decide, tasks, request, patientId } = await fixture(t);
  const initial = await draft("Add Reading at 8 PM for 30 minutes");
  const ambiguous = await ask("Actually, move that to 9");
  assert.equal(ambiguous.proposals.length, 0);
  assert.match(ambiguous.answer, /AM or PM/);
  const moved = await draft("Move that to 9 PM");
  const resized = await draft("Make it 20 minutes");
  assert.deepEqual(resized.operations, [{ op: "create", category: "other", title: "Reading", start_at: "2026-12-03T21:00", duration_minutes: 20 }]);

  const conversation = (await request("GET", `/api/patients/${patientId}/assistant/conversation`)).json();
  const proposals = conversation.messages.flatMap((m) => m.display?.proposals ?? []);
  assert.deepEqual(proposals.map(({ id, status }) => [id, status]), [
    [initial.id, "superseded"], [moved.id, "superseded"], [resized.id, "pending"],
  ]);
  for (const old of [initial, moved]) {
    const result = await decide(old);
    assert.equal(result.statusCode, 422);
    assert.match(result.body, /already superseded/);
  }
  assert.equal(tasks().some((task) => task.title === "Reading"), false);
  assert.equal((await decide(resized)).statusCode, 200);
  assert.equal(tasks().filter((task) => task.title === "Reading").length, 1);
  assert.equal(tasks().find((task) => task.title === "Reading").duration_minutes, 20);
  const closed = await ask("Make it 15 minutes");
  assert.equal(closed.proposals.length, 0);
  assert.match(closed.answer, /no longer pending/);
});

test("a rejected draft revision keeps the last valid proposal and its planned time", async (t) => {
  const { ask, draft, db, tasks, decide } = await fixture(t);
  const original = await draft("Move the park to 5:10 PM");
  const before = tasks();
  const invalid = await ask("Move it to 4 PM");
  assert.equal(invalid.proposals.length, 0);
  assert.match(invalid.answer, /time has passed/);
  assert.equal(db.prepare("SELECT status FROM schedule_proposals WHERE id=?").get(original.id).status, "pending");
  const shorter = await draft("Make it 20 minutes");
  assert.deepEqual(shorter.operations, [
    { op: "move", task_id: original.operations[0].task_id, start_at: "2026-12-03T17:10" },
    { op: "resize", task_id: original.operations[0].task_id, duration_minutes: 20 },
  ]);
  assert.deepEqual(tasks(), before);
  const outdated = await decide(original);
  assert.equal(outdated.statusCode, 422);
  assert.match(outdated.body, /already superseded/);
});
test("duration before the activity keeps the whole name without connecting words", async (t) => {
  const { draft } = await fixture(t);
  for (const [request, minutes] of [
    ["Schedule 45 minutes of board games at 8 PM", 45],
    ["Add a half hour of board games at 9 PM", 30],
  ]) {
    const p = await draft(request);
    assert.equal(p.operations[0].title, "board games");
    assert.equal(p.operations[0].duration_minutes, minutes);
    assert.equal(p.validation.requires_caregiver_approval, true);
  }
});
test("carer sees a pending proposal and the calendar stays as it was", async (t) => {
  const { ask, tasks } = await fixture(t, "family_caregiver");
  const before = tasks();
  const r = await ask("Could you add a 15 minute walk at 7:30 PM today?");
  assert.equal(r.proposals[0]?.operations[0].title, "walk", r.answer);
  assert.match(r.brief.lines.join(" "), /parent needs to approve/i);
  assert.deepEqual(tasks(), before);
});
test("incomplete, different-day, unavailable and conflicting times get explanations", async (t) => {
  const { ask, tasks } = await fixture(t);
  const before = tasks();
  for (const [text, expected] of [
    ["Add reading today", /activity and a time/],
    ["Add drawing at 8", /AM or PM/],
    ["Schedule a walk tomorrow at 8 pm", /one-time/],
    ["Add a walk at 9 pm every day", /one-time/],
    ["Add a walk at 23:50 for an hour", /midnight|activity and a time/],
    ["Add pottery at 2 pm", /passed/],
    ["Add a walk at 6:50 pm", /overlap/i],
    ["Move bowling to 9 pm", /couldn't find/],
    ["Move the speech call to 8 pm", /fixed|care plan|couldn't find/i],
    ["Add a walk at 22:70", /valid clock/],
  ]) {
    const r = await ask(text);
    assert.equal(r.proposals.length, 0, text);
    assert.match(r.answer, expected, text + " " + r.answer);
    assert.deepEqual(tasks(), before);
  }
});
test("view-only family members get a clear answer before a model call", async (t) => {
  const { ask, tasks } = await fixture(t, "relative");
  const before = tasks();
  const r = await ask("Schedule a walk at 8 PM");
  assert.match(r.answer, /view the calendar/);
  assert.equal(r.proposals.length, 0);
  assert.deepEqual(tasks(), before);
});

test("newer activity details invalidate a pending change", async (t) => {
  const { draft, db, decide, tasks } = await fixture(t);
  const p = await draft("Move the park to 5:10 PM");
  db.prepare("UPDATE tasks SET version=version+1 WHERE id=?").run(p.operations[0].task_id);
  const before = tasks();
  assert.equal((await decide(p)).statusCode, 409);
  assert.deepEqual(tasks(), before);
});
test("record chat stays scoped and voice drafts include time and approval in the spoken text", async (t) => {
  const { request, patientId, db } = await fixture(t);
  const { id } = db.prepare("SELECT id FROM documents WHERE patient_id=? LIMIT 1").get(patientId);
  const ask = async (params) =>
    (
      await request("POST", "/api/patients/" + patientId + "/assistant/messages", {
        text: "Schedule Story time at 8:30 p.m.",
        mode: "voice",
        ...params,
      })
    ).json();
  assert.deepEqual((await ask({ document_ids: [id] })).proposals, []);
  const r = await ask({});
  assert.equal(r.proposals.length, 1, r.answer);
  assert.match(r.brief.lines.join(" "), /Story time.*8:30 PM.*approve/);
});
test("a flexible activity fits an actual gap and only the newest draft can be approved", async (t) => {
  const { draft, decide, db, tasks } = await fixture(t);
  const p = await draft("Can you fit in twenty minutes of reading after dinner?");
  assert.equal(p.operations[0].start_at, "2026-12-03T19:05");
  assert.equal(p.operations[0].duration_minutes, 20);
  const q = await draft("Actually make it 15 minutes");
  assert.equal(q.operations[0].title, "reading");
  assert.equal(q.operations[0].duration_minutes, 15);
  assert.equal(db.prepare("SELECT status FROM schedule_proposals WHERE id=?").get(p.id).status, "superseded");
  assert.equal((await decide(p)).statusCode, 422);
  assert.equal((await decide(q)).statusCode, 200);
  assert.equal(tasks().filter((t) => t.title === "reading").length, 1);
});
test("ranges, relative movement and impossible windows", async (t) => {
  const { draft, ask } = await fixture(t);
  const p = await draft("Schedule puzzles from 8:05 PM to 8:30 PM");
  assert.equal(p.operations[0].duration_minutes, 25);
  const q = await draft("Move the park ten minutes later");
  assert.equal(q.operations[0].start_at, "2026-12-03T17:10");
  const r = await ask("Fit in 60 minutes of sewing before dinner");
  assert.equal(r.proposals.length, 0);
  assert.match(r.answer, /couldn’t fit/);
});
test("a scheduled appointment can bound a new activity without changing the appointment", async t => {
  const { draft, ask, tasks, decide } = await fixture(t);
  const original = tasks();
  for (const [text, title, start] of [
    ["Could we fit 15 minutes of dancing after speech therapy?", "dancing", "17:45"],
    ["Add painting before speech therapy for 10 minutes", "painting", "16:15"],
    ["Fit in 10 minutes of puzzles between speech therapy and dinner", "puzzles", "17:45"],
  ]) {
    const p = await draft(text);
    assert.equal(p.operations.length, 1);
    const [op] = p.operations;
    assert.equal(op.op, "create");
    assert.equal(op.title, title);
    assert.equal(op.start_at, "2026-12-03T" + start);
    assert.equal((await decide(p, false)).statusCode, 200);
  }
  for (const text of [
    "Move speech therapy after dinner",
    "Add speech therapy before dinner for 10 minutes",
    "Fit in 10 minutes of therapy after speech therapy",
    "Fit in 10 minutes of drawing after the dentist appointment",
  ]) {
    assert.deepEqual((await ask(text)).proposals, [], text);
  }
  assert.deepEqual(tasks(), original);
});

test("a flexible activity must fit both named boundaries, regardless of mention order", async t => {
  const { draft, ask, tasks, decide } = await fixture(t);
  const before = tasks();
  for (const text of [
    "Squeeze in 15 minutes of drawing between the park and dinner",
    "Set aside 15 minutes for drawing before dinner but after the park",
    "Fit in drawing for 15 minutes after the park and before dinner",
  ]) {
    const proposal = await draft(text);
    const [op] = proposal.operations;
    assert.equal(op.title, "drawing");
    assert.equal(op.start_at, "2026-12-03T17:45");
    assert.equal(op.duration_minutes, 15);
    assert.equal((await decide(proposal, false)).statusCode, 200);
  }
  for (const text of [
    "Fit in 20 minutes of drawing between the park and dinner",
    "Fit in 10 minutes of drawing after dinner and before the park",
    "Fit in 10 minutes of drawing between the park and the concert",
    "Fit in 10 minutes of drawing between the park and dinner and bath",
  ]) {
    const reply = await ask(text);
    assert.equal(reply.proposals.length, 0, text);
    assert.match(reply.answer, /couldn’t fit|reference activity|calendar should I use/i);
  }
  assert.deepEqual(tasks(), before);
});

test("a social check-in works without records offline", async (t) => {
  const { ask } = await fixture(t);
  for (const text of ["How are you?", "Hey Saathi, how’s your day going?"]) {
    const r = await ask(text);
    assert.equal(r.provider, "rules");
    assert.match(r.answer, /thanks for asking/i);
    assert.equal(r.proposals.length, 0);
  }
});
function simulated(t, respond) {
  const was = config.llm.provider;
  const calls = [];
  t.after(() => {
    config.llm.provider = was;
    setApiClientForTests(null);
  });
  setApiClientForTests({
    beta: {
      messages: {
        create: async (args) => {
          calls.push(structuredClone(args));
          const content = respond(calls.length);
          return {
            model: "simulated",
            stop_reason: content[0].type === "text" ? "end_turn" : "tool_use",
            usage: { input_tokens: 100, output_tokens: 20 },
            content,
          };
        },
      },
    },
  });
  config.llm.provider = "api";
  return calls;
}
test("social turns bypass an available model and all tools, but mixed questions still read the plan", async (t) => {
  const { ask, request, patientId, db } = await fixture(t);
  const calls = simulated(t, () => {
    throw new Error("unexpected call");
  });
  for (const text of ["how are you", "Hi, how are you doing today?", "how’s it going?", "Hello 👋", "Thanks, Saathi!"]) {
    const r = await ask(text);
    assert.equal(r.provider, "rules");
    assert.equal(r.model, null);
    assert.equal(r.used_fallback, false);
    assert.deepEqual(r.tool_trace, []);
    assert.deepEqual(r.citations, []);
    assert.doesNotMatch(r.answer, /notes|couldn.t verify/i);
  }
  const { id } = db.prepare("SELECT id FROM documents WHERE patient_id=? LIMIT 1").get(patientId);
  const scoped = await request("POST", "/api/patients/" + patientId + "/assistant/messages", {
    text: "How are you?",
    mode: "voice",
    document_ids: [id],
  });
  assert.deepEqual(scoped.json().tool_trace, []);
  assert.match(scoped.json().answer, /thanks for asking/i);
  assert.equal(calls.length, 0);
  const mixed = await ask("Hi, what's next?");
  assert.match(mixed.answer, /4:30 PM/);
  assert.ok(mixed.tool_trace.length > 0);
});
const use = (name, input) => ({ type: "tool_use", id: name, name, input });
test("a changed reference is checked again after the model responds", async t => {
  const { db, patientId, ask } = await fixture(t);
  const calls = simulated(t, () => {
    db.prepare("UPDATE tasks SET version=version+1 WHERE patient_id=? AND title='Dinner'").run(patientId);
    return [use("draft_today_event", { action: "add", title: "reading" })];
  });
  const r = await ask("When is dinner? Fit in 20 minutes of reading after it.");
  assert.equal(calls.length, 1);
  assert.deepEqual(r.proposals, []);
  assert.match(r.answer, /reference event changed/);
  assert.doesNotMatch(r.answer, /6:00 PM/);
});

test("the API planner receives the proposed activity when changing only its duration", async t => {
  const f = await fixture(t);
  const calls = simulated(t, n => [use("draft_today_event", n === 1
    ? { action: "add", title: "painting", start: "20:00", duration_minutes: 20 }
    : { action: "edit", title: "painting", duration_minutes: 15 })]);
  const first = await f.draft("Add painting at 8 pm for 20 minutes");
  const change = await f.ask("Make it 15 minutes");
  assert.equal(change.provider, "api", change.answer);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].messages.length, 1);
  const input = JSON.parse(calls[1].messages[0].content);
  assert.equal(input.request, "Make it 15 minutes");
  assert.deepEqual(input.pending, { action: "add", title: "painting", start: "20:00", duration_minutes: 20 });
  assert.equal(change.proposals.length, 1);
  assert.equal(change.proposals[0].operations[0].duration_minutes, 15);
  assert.equal(change.proposals[0].operations[0].start_at, "2026-12-03T20:00");
  assert.equal((await f.decide(first)).statusCode, 422);
});

test("a parent decision while a revision is being interpreted closes the original draft", async t => {
  const f = await fixture(t);
  const original = await f.draft("Add sketching at 8 PM for 20 minutes");
  const old = config.llm.provider;
  config.llm.provider = "api";
  t.after(() => { config.llm.provider = old; setApiClientForTests(null); });
  setApiClientForTests({ beta: { messages: { create: async () => {
    assert.equal((await f.decide(original)).statusCode, 200);
    return { model: "local", stop_reason: "tool_use", usage: {},
      content: [use("draft_today_event", { action: "edit", title: "sketching", duration_minutes: 15 })] };
  } } } });
  const response = await f.ask("Make that 15 minutes");
  assert.match(response.answer, /no longer pending/);
  assert.deepEqual(response.proposals, []);
  const events = f.tasks().filter(t => t.title === "sketching");
  assert.equal(events.length, 1);
  assert.equal(events[0].duration_minutes, 20);
});

test("schedule chat shows progress for the actual reads and stops at the preview", async t => {
  const f = await fixture(t);
  const before = f.tasks();
  const calls = simulated(t, n => n === 1
    ? [use("get_schedule", { start_date: "2026-12-03", end_date: "2026-12-03" })]
    : [use("draft_today_event", { action: "add", title: "choir", start: "20:00", duration_minutes: 20 })]);
  const res = await f.request("POST", "/api/patients/" + f.patientId + "/assistant/messages",
    { text: "Add choir at 8 pm for 20 minutes.", mode: "text" }, { accept: "text/event-stream" });
  assert.equal(res.statusCode, 200);
  const events = [...res.body.matchAll(/event: (\w+)\ndata: (.*)\n\n/g)].map(m => [m[1], JSON.parse(m[2])]);
  assert.deepEqual(events.filter(([type]) => type === "tool_call").map(([, data]) => data.label),
    ["Checking today's plan", "Preparing a calendar preview"]);
  assert.equal(events.at(-1)[0], "done");
  assert.equal(events.at(-1)[1].proposals.length, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(f.tasks(), before);
});

test("family chat shares a deadline across model calls, then uses the local calendar once", async t => {
  const f = await fixture(t);
  const before = f.tasks();
  const timeouts = [];
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const old = config.llm.provider;
  config.llm.provider = "api";
  t.after(() => {
    config.llm.provider = old;
    setApiClientForTests(null);
  });
  setApiClientForTests({ beta: { messages: { create: async (_, options) => {
    timeouts.push(options.timeout);
    elapsed += 8000;
    return { model: "local", stop_reason: "tool_use", usage: {},
      content: [use("get_schedule", { start_date: "2026-12-03", end_date: "2026-12-03" })] };
  } } } });
  const r = await f.ask("Add choir at 8 pm for 20 minutes.");
  assert.deepEqual(timeouts, [15000, 7000]);
  assert.equal(r.provider, "rules");
  assert.match(r.notice, /Model offline.*calendar/);
  assert.equal(r.proposals.length, 1);
  assert.equal(r.proposals[0].operations[0].start_at, "2026-12-03T20:00");
  assert.deepEqual(f.tasks(), before);
});

test("simulated API checks today, finds a gap, drafts once and falls back locally on outage", async (t) => {
  const { ask, db, tasks } = await fixture(t);
  await ask("What is next?");
  const before = tasks();
  const date = "2026-12-03",
    range = { start_date: date, end_date: date };
  const calls = simulated(t, (n) => {
    if (n === 1) return [use("get_schedule", range)];
    if (n === 2)
      return [
        use("find_available_time_slots", { date, duration_minutes: 20, window: { start: "18:45", end: "19:30" } }),
        use("detect_schedule_conflicts", range),
      ];
    if (n === 3)
      return [use("draft_today_event", { action: "add", title: "painting", duration_minutes: 20, relation: "after", anchor: "dinner" })];
    throw new Error("offline");
  });
  const text = "Can we fit in 20 minutes of painting after dinner?";
  const r = await ask(text);
  assert.equal(r.provider, "api", r.answer);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].tools.map((t) => t.name).sort(), [
    "detect_schedule_conflicts",
    "draft_today_event",
    "find_available_time_slots",
    "get_schedule",
    "plan_after_delay",
  ]);
  assert.equal(calls[0].messages.length, 1);
  assert.deepEqual(JSON.parse(calls[0].messages[0].content), { today: date, local_time: "16:05", request: text });
  assert.equal(r.tool_trace.filter((x) => x.ok).length, 4);
  assert.equal(r.proposals[0].operations[0].start_at, date + "T19:05");
  const r2 = await ask("Move dinner to 6:05 PM for 35 minutes");
  assert.equal(calls.length, 4);
  assert.equal(r2.provider, "rules");
  assert.equal(r2.proposals.length, 1, r2.answer);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM schedule_proposals WHERE status='pending'").get().n, 2);
  assert.deepEqual(tasks(), before);
});
test("an unsupported model time cannot replace the requested time", async (t) => {
  const { ask } = await fixture(t);
  simulated(t, () => [use("draft_today_event", { action: "add", title: "painting", start: "21:00" })]);
  const r = await ask("Add painting at 8 pm");
  assert.equal(r.provider, "rules");
  assert.equal(r.proposals.length, 1);
  assert.equal(r.proposals[0].operations[0].start_at, "2026-12-03T20:00");
});
test("a reported overrun can use the scheduling tool without applying changes", async (t) => {
  const { ask, tasks } = await fixture(t);
  const before = tasks();
  const calls = simulated(t, () => [use("plan_after_delay", { delay_minutes: 15 })]);
  const r = await ask("The park ran 15 minutes late, what can we still fit?");
  assert.equal(r.provider, "api", r.answer);
  assert.equal(calls.length, 1);
  assert.ok(r.tool_trace.some((x) => x.name === "plan_after_delay" && x.ok));
  assert.deepEqual(tasks(), before);
});

test("time budgets work across verbs, but an explicit negative leaves no draft", async (t) => {
  const { draft, ask } = await fixture(t);
  for (const text of [
    "Could we set aside ten minutes for beads before dinner?",
    "Block off 10 minutes for beads before dinner",
    "Spare ten minutes for beads before dinner",
    "Find us 10 minutes for beads before dinner",
    "Could you find me ten minutes for beads before dinner?",
    "Could we fit ten minutes of beads before dinner?",
  ]) {
    const p = await draft(text);
    assert.equal(p.operations[0].title, "beads");
    assert.equal(p.operations[0].duration_minutes, 10);
    assert.equal(p.operations[0].start_at, "2026-12-03T16:15");
  }
  const r = await ask("Don't schedule beads at 8 PM");
  assert.equal(r.proposals.length, 0);
  assert.match(r.answer, /leave today/);
});
