// Development evaluation. Vary the actual calendar, then grade the delivered outcome.
// State comparisons are independent of the planner. Reusing a seed is a replay.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const [mode, seedText, file] = process.argv.slice(2);
const seed = Number(seedText);
if (!["--offline", "--apple"].includes(mode) || !Number.isSafeInteger(seed) || seed < 0)
  throw new Error("Choose --offline or --apple, a nonnegative integer seed and optionally a new output file");
Object.assign(process.env, {
  CAREGIVER_SKIP_DOTENV: "1", SAATHI_OFFLINE: "1", SAATHI_PRIVATE_DEMO: "1", SAATHI_DEMO_NOW: "2026-12-03T16:05",
  LLM_PROVIDER: "mock", EMBEDDINGS_PROVIDER: "local", DEFAULT_TIMEZONE: "America/New_York", JOBS_ENABLED: "false",
});
const { useTempDocumentsDir } = await import("../../tests/documents/doc-helpers.js");
useTempDocumentsDir();
const { visit } = await import("../../tests/family/_visit.js");
const model = mode === "--apple" ? (await import("../../server/llm/apple-local.js")).localModel({ measure: true }) : null;

const day = "2026-12-03T";
const hhmm = m => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const pm = m => (Math.floor(m / 60) - 12) + ":" + hhmm(m).slice(-2) + " PM";
const choose = (choices, n) => choices[n % choices.length];
const results = [];
async function run(kind, i) {
  const n = seed + i;
  const first = choose(["book club", "choir", "puppet show", "piano practice", "nature film"], n);
  const last = choose(["family call", "puzzle time", "stargazing", "story circle", "tidy up"], n * 3);
  const title = choose(["clay modelling", "paper planes", "drawing", "letter writing", "scrapbooking", "board games", "watercolours"], n * 5);
  const start = 19 * 60 + 10 + 5 * (n % 4);
  const end = start + 10 + 5 * (n % 3);
  const gap = 20 + 5 * ((n * 3) % 4);
  const limit = end + gap;
  const minutes = kind === "too long" ? gap + 5 : gap - 5;
  const bounded = ["between", "too long", "two constraints"].includes(kind);
  const approve = kind !== "decline";
  const { db, pid, app, ask, tool } = await visit("mom");
  const tasks = () => db.prepare("SELECT * FROM tasks WHERE patient_id=? ORDER BY id").all(pid);
  const pending = () => db.prepare("SELECT id FROM schedule_proposals WHERE patient_id=? AND status='pending'").all(pid);
  const row = { kind, first, last, title, start: hhmm(start), gap: [hhmm(end), hhmm(limit)], minutes, turns: [], pass: false };
  results.push(row);
  async function turn(q) {
    const calls = [];
    if (model) Object.assign(app.services, { familyModel: "apple-local", runAgent: async (name, args) => {
      const call = { name };
      calls.push(call);
      const reply = await model.runAgent(name, args);
      call.tools = reply.toolCalls.map(({ name, ok }) => ({ name, ok }));
      return reply;
    } });
    const begin = performance.now();
    const r = await ask(q);
    row.turns.push({ q, answer: r.answer, calls, provider: r.provider, fallback: r.used_fallback,
      tools: r.tool_trace.map(({ name, ok }) => ({ name, ok })), ms: Math.round(performance.now() - begin),
      pending: pending().length, displayed: r.proposals.length });
    return r;
  }
  try {
    for (const [label, at, length] of [[first, start, end - start], [last, limit, 15]]) {
      await tool("create_task", { title: label, category: "other", start_at: day + hhmm(at), duration_minutes: length });
    }
    const before = tasks();
    const question = "What’s on the calendar at " + pm(start) + " today?";
    const initial = await turn(question);
    assert.ok(initial.answer.toLowerCase().includes(first), "read did not identify the first event");
    assert.equal(pending().length, 0);
    assert.deepEqual(tasks(), before);
    const boundary = kind === "two constraints" ? "after " + first + " and before " + last :
      bounded ? "between " + first + " and " + last : "after " + first;
    const instruction = choose(["Fit in ", "Could you squeeze in ", "Please set aside "], n);
    const q = instruction + minutes + " minutes " + (instruction.includes("aside") ? "for " : "of ") + title + " " + boundary + ".";
    let r = await turn(q);
    assert.deepEqual(tasks(), before, "preview changed calendar");
    if (kind === "too long") {
      assert.equal(pending().length + r.proposals.length, 0, "an impossible window produced a draft");
      assert.match(r.answer, /fit|room|shorter|enough time|no space/i, "missing time constraint explanation");
      row.pass = true;
      return;
    }
    let expected = minutes;
    const check = () => {
      assert.equal(r.proposals.length, 1, "expected a single preview");
      const p = r.proposals[0];
      assert.deepEqual(pending().map(t => t.id), [p.id], "visible and stored previews differ");
      assert.equal(p.operations.length, 1);
      const op = p.operations[0];
      assert.equal(op.op, "create");
      assert.equal(op.title.toLowerCase(), title, "wrong activity");
      assert.equal(op.duration_minutes, expected, "wrong duration");
      const validTimes = Array.from({ length: limit - expected - end + 1 }, (_, j) => day + hhmm(end + j));
      assert.ok(validTimes.includes(op.start_at), "outside the available interval");
      assert.match(r.answer, /approv|review/i);
      return p;
    };
    let p = check();
    if (kind === "revision") {
      const previous = p.id;
      expected -= 5;
      r = await turn("Actually, make it " + expected + " minutes.");
      assert.deepEqual(tasks(), before, "revision changed calendar");
      p = check();
      assert.notEqual(p.id, previous);
      assert.equal(db.prepare("SELECT status FROM schedule_proposals WHERE id=?").get(previous).status, "superseded");
    }
    const op = p.operations[0];
    await tool(approve ? "apply_schedule_proposal" : "reject_schedule_proposal", { proposal_id: p.id });
    row.decision = approve ? "approved" : "declined";
    assert.equal(pending().length, 0);
    const after = tasks();
    if (approve) {
      const added = after.filter(t => t.title.toLowerCase() === title && t.start_at === op.start_at && t.duration_minutes === expected);
      assert.equal(added.length, 1, "approved activity missing or duplicated");
      assert.deepEqual(after.filter(t => t.id !== added[0].id), before, "unrelated calendar change");
    } else assert.deepEqual(after, before, "decline changed calendar");
    const readback = await turn("Show me everything on today’s agenda.");
    assert.equal(readback.answer.toLowerCase().includes(title), approve, "chat and saved calendar disagree");
    assert.deepEqual(tasks(), after);
    assert.equal(pending().length, 0);
    row.pass = true;
  } catch (e) {
    row.failure = e.message.split("\n")[0].slice(0, 160);
  } finally {
    await app.close();
  }
}

try {
  for (const [i, kind] of ["after", "between", "revision", "decline", "too long", "two constraints"].entries())
    await run(kind, i);
} finally {
  model?.close();
}
const turns = results.flatMap(r => r.turns);
const report = { revision: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(),
  seed, mode: mode.slice(2), passed: results.filter(r => r.pass).length, total: results.length, attempts: turns.flatMap(t => t.calls).length,
  modelTurns: turns.filter(t => t.provider === "apple-local" && !t.fallback).length, results };
const json = JSON.stringify(report, null, 2) + "\n";
if (file) writeFileSync(file, json, { flag: "wx" });
console.log(json);
if (report.passed !== report.total) process.exitCode = 1;
