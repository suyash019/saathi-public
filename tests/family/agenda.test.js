import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
const { visit } = await import("./_visit.js");
const { calendarQuestion } = await import("../../server/assistant/dates.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();

test("spoken clock lookups stay on the selected person's calendar and never rewrite a command", () => {
  const read = text => calendarQuestion(text, ["Amelia"]);
  assert.deepEqual(read("What’s on Amelia’s agenda at a quarter past five?").times, ["05:15", "17:15"]);
  assert.deepEqual(read("What's scheduled at half past eleven in the morning?").times, ["11:30"]);
  assert.deepEqual(read("What's happening at quarter to midnight?").times, ["23:45"]);
  assert.deepEqual(read("What's on at a quarter to noon?").times, ["11:45"]);
  assert.equal(read("What's on the calendar at half past 3:35?").invalid_clock, true);
  assert.equal(read("What's on Ruth's agenda at four?"), null);
  assert.equal(read("Add a walk at quarter to five."), null);
});

test("appointment format, preparation and the next named activity come from the current calendar", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  assert.match((await ask("When are we seeing Lena?")).answer, /4:30 PM/);
  const format = await ask("Is that on the phone or in person?");
  assert.match(format.answer, /video call with Lena.*4:30 PM/);
  assert.doesNotMatch(format.answer, /contacts|555-/);
  assert.ok(format.citations.some(c => c.verified));
  const prep = await ask("What should I have ready for it?");
  assert.match(prep.answer, /talker.*more/i);
  assert.ok(prep.citations.some(c => c.verified));
  assert.match((await ask("What about after dinner?")).answer, /Bath.*6:45 PM/);
});

test("embedded questions use the same schedule, care circle and dated observations as direct questions", async ctx => {
  const { app, ask, send } = await visit();
  ctx.after(() => app.close());
  for (const [q, expected] of [
    ["Could you please check what time dinner is?", /Dinner is at 6:00 PM/],
    ["I want to know when the park visit starts", /Park with Ruth is at 5:00 PM/],
    ["Can you still tell me what’s left today?", /Current and upcoming/],
    ["I was wondering how he is doing today", /laugh|slept badly/i],
    ["Would you tell me who Lena is?", /speech therapist/i],
    ["Do you know when speech therapy ends?", /4:30 PM to 5:00 PM/],
    ["Please remind me what the teacher noticed at lunchtime.", /half his lunch/i],
    ["Could you show me how he tells me no?", /turn.*head/i],
  ]) {
    const r = await ask(q);
    assert.match([r.brief.lead, ...r.brief.lines].join(" "), expected, q);
    assert.ok(r.citations.some(c => c.verified), q);
    assert.deepEqual(r.proposals, []);
    assert.equal((await send("assistant/conversation")).messages.at(-2).text, q);
  }
});

test("finish and duration questions use the live scheduled interval", async ctx => {
  const { app, ask, db, pid } = await visit();
  ctx.after(() => app.close());
  app.services.runAgent = async () => assert.fail("a single calendar item is sufficient");
  const first = await ask("What time does speech therapy finish?");
  assert.match(first.brief.lead, /30 minutes.*4:30 PM to 5:00 PM/);
  assert.ok(first.citations.some(c => c.verified));
  db.prepare("UPDATE tasks SET duration_minutes=25 WHERE patient_id=? AND title LIKE 'Speech therapy%'").run(pid);
  assert.match((await ask("How long does it last?")).brief.lead, /25 minutes.*4:30 PM to 4:55 PM/);
  assert.match((await ask("When is dinner over?")).brief.lead, /45 minutes.*6:00 PM to 6:45 PM/);
  assert.match((await ask("What time does the park visit finish?")).brief.lead, /45 minutes.*5:00 PM to 5:45 PM/);
  assert.match((await ask("How long is the speech appointment?")).brief.lead, /25 minutes.*4:30 PM to 4:55 PM/);
});

test("an attendance question checks the requested date and keeps the school subject for one follow-up", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  for (const [q, day] of [["Is school tomorrow?", /tomorrow/], ["What about next Tuesday?", /Tue 8 Dec/], ["How about today?", /School bus/]]) {
    const r = await ask(q);
    assert.match(r.answer, day);
    assert.match(r.answer, /confirm attendance/);
    assert.doesNotMatch(r.answer, /school is closed|swimming|Ruth|555-/i);
    assert.ok(r.tool_trace.some(t => t.name === "get_schedule" && t.ok));
  }
});

for (const role of ["mom", "grandma"]) {
  test(role + " sees their own recorded duty hours or an explicit gap", async ctx => {
    const { app, ask } = await visit(role);
    ctx.after(() => app.close());
    for (const q of ["Who is on duty right now?", "When does the shift finish?"]) {
      const r = await ask(q);
      assert.match(r.answer, role === "mom" ? /don’t see duty hours/ : /3:00 PM to 7:30 PM.*scheduled now/s);
      assert.ok(r.tool_trace.some(t => t.name === "get_shift" && t.ok));
      assert.doesNotMatch(r.answer, /2:30|7:00 PM/);
    }
  });

  test(role + " can distinguish calendar entries, outstanding activities and recorded completions", async ctx => {
    const { app, ask, db, pid, tool } = await visit(role);
    ctx.after(() => app.close());
    let calls = 0;
    app.services.runAgent = async () => { calls++; throw new Error("Unexpected model call"); };
    const full = await ask("What have we got on today?");
    assert.ok(full.brief.agenda);
    assert.match(full.details, /School bus/);
    assert.match((await ask("What have we already done?")).answer, /Nothing is marked done/);
    const pending = await ask("What's still left to do?");
    assert.match(pending.details, /Due by 5:30 PM.*Maple Street/);
    assert.match(pending.details, /Leg stretches/);
    assert.doesNotMatch(pending.details, /School bus|Snack/);
    const afternoon = await ask("What's the plan for the rest of the afternoon?");
    assert.match(afternoon.details, /Speech therapy/);
    assert.doesNotMatch(afternoon.details, /Dinner|Bath/);
    const task = db.prepare("SELECT id FROM tasks WHERE patient_id=? AND start_at='2026-12-03T16:00'").get(pid);
    await tool("complete_task", { task_id: task.id });
    const done = await ask("What's marked done today?");
    assert.match(done.details, /Leg stretches/);
    assert.doesNotMatch(done.details, /School bus|Dinner/);
    assert.doesNotMatch((await ask("What's left to do today?")).details, /Leg stretches/);
    assert.equal(calls, 0);
  });

  test(role + " sees the complete docket and the actual item at a given time", async ctx => {
    const { app, ask, db, pid } = await visit(role);
    ctx.after(() => app.close());
    const tasks = db.prepare("SELECT title FROM tasks WHERE patient_id=? AND start_at LIKE '2026-12-03%' AND status='scheduled' ORDER BY start_at").all(pid);
    app.services.runAgent = async () => assert.fail("These questions have a direct answer");
    for (const q of ["what are all items on the docket for today", "Show me everything on today’s agenda", "List today’s full schedule"]) {
      const day = await ask(q);
      assert.ok(day.brief.agenda, q);
      assert.ok(day.tool_trace.some(t => t.name === "get_schedule" && t.ok));
      assert.equal(day.details.split("\n").length, tasks.length);
      for (const item of tasks) assert.ok(day.details.includes(item.title), item.title);
      assert.ok(day.citations.some(c => c.verified));
      assert.deepEqual(day.proposals, []);
    }
    for (const q of ["What is on the calendar at five?", "What’s on the calendar at 5 PM today?", "What's on at 17:00?", "What time is the park with Ruth?"]) {
      const reply = await ask(q);
      assert.match(reply.brief.lead, /^Park with Ruth.*5:00 PM/, q);
      assert.ok(reply.citations.some(c => c.verified), q);
      assert.ok(!reply.card?.draft);
    }
    assert.match((await ask("What’s happening at 4:45 PM?")).brief.lead, /Speech therapy.*4:30 PM to 5:00 PM/);
    assert.match((await ask("What's on Timmy's calendar at quarter to seven this evening?")).brief.lead, /Bath.*6:45 PM/);
    assert.match((await ask("What’s planned at half past four in the afternoon?")).brief.lead, /Speech therapy/);
    assert.match((await ask("What’s on at five in the morning?")).answer, /don’t see.*5:00 AM/);
    assert.match((await ask("What’s on the calendar at 7?")).answer, /7:00 AM or 7:00 PM/);
    assert.match((await ask("What is on our calendar at 8:35 tonight?")).answer, /don’t see.*8:35 PM/);
    const choice = await ask("Gupi poopi, or noopi scoopi?");
    assert.match(choice.brief.lead, /What are you deciding between/);
    assert.deepEqual(choice.citations, []);
    assert.deepEqual(choice.proposals, []);
    assert.ok(!choice.card?.draft);
  });
}

test("the calendar and chat agree on which events carry past midnight", async ctx => {
  const { app, ask, tool } = await visit("mom");
  ctx.after(() => app.close());
  const create = (title, start_at, duration_minutes) => tool("create_task", { title, category: "other", start_at, duration_minutes });
  await create("Night train", "2026-12-03T23:50", 30);
  await create("Late pickup", "2026-12-04T23:59", 1);
  const list = async (start_date, end_date = start_date) => (await tool("get_schedule", { start_date, end_date })).tasks;
  const tomorrow = await list("2026-12-04");
  assert.equal(tomorrow.filter(t => t.title === "Night train").length, 1);
  assert.equal(tomorrow.find(t => t.title === "Night train").end_at, "2026-12-04T00:20");
  assert.equal((await list("2026-12-03", "2026-12-04")).filter(t => t.title === "Night train").length, 1);
  assert.ok(!(await list("2026-12-05")).some(t => t.title === "Late pickup"));
  const agenda = await ask("Show me tomorrow’s full schedule.");
  assert.match(agenda.details, /Until 12:20 AM.*Night train/);
  assert.match(agenda.details, /11:59 PM.*Late pickup/);
  const active = await ask("What's on at 12:05 AM tomorrow?");
  assert.match(active.brief.lead, /Night train.*12:20 AM.*tomorrow/);
  assert.doesNotMatch((await ask("What's on at 12:20 AM tomorrow?")).answer, /Night train/);
});

test("time lookups reflect the calendar after the parent approves a change", async ctx => {
  const { app, ask, tool } = await visit("mom");
  ctx.after(() => app.close());
  const suggestion = await ask("Move Park with Ruth to 5:10 pm.");
  assert.equal(suggestion.proposals.length, 1, suggestion.answer);
  assert.match((await ask("What’s on the calendar at five?")).brief.lead, /Park with Ruth/);
  await tool("apply_schedule_proposal", { proposal_id: suggestion.proposals[0].id });
  const old = await ask("What’s on the calendar at 5 PM today?");
  assert.doesNotMatch(old.answer, /Park with Ruth/);
  assert.match((await ask("What's happening at 5:10 PM?")).brief.lead, /Park with Ruth.*5:10 PM/);
});
