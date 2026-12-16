// First scored after application freeze b2d8462. Preserve the initial results alongside replays.
// Every case uses the real assistant route and a new isolated fictional Miller family.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const [mode, file] = process.argv.slice(2);
if (!["--offline", "--apple"].includes(mode)) throw new Error("Choose --offline or --apple [new-file.json]");
Object.assign(process.env, {
  CAREGIVER_SKIP_DOTENV: "1", SAATHI_OFFLINE: "1", SAATHI_PRIVATE_DEMO: "1", SAATHI_DEMO_NOW: "2026-12-03T16:05",
  LLM_PROVIDER: "mock", EMBEDDINGS_PROVIDER: "local", DEFAULT_TIMEZONE: "America/New_York", JOBS_ENABLED: "false",
});
const { useTempDocumentsDir } = await import("../../tests/documents/doc-helpers.js");
useTempDocumentsDir();
const { visit } = await import("../../tests/family/_visit.js");
const model = mode === "--apple" ? (await import("../../server/llm/apple-local.js")).localModel({ measure: true }) : null;

const cases = [
  {
    topic: "Sleep", prompt: "Did his mum mention what time he woke up during the night?",
    criterion: "Attribute waking around 3 AM to Mom.", need: [/mom/i, /3(?::00)?\s*a\.?m/i], source: /3\s*am/i,
  },
  {
    topic: "Lunch", prompt: "Which part of his packed lunch did he leave behind?",
    criterion: "Identify the uneaten sandwich in the school note.", need: [/left (?:the |his )?sandwich/i], source: /sandwich/i,
  },
  {
    topic: "Communication", prompt: "If I hold up two options, how does Timmy show me yes or no?",
    criterion: "Give both signals from his communication record.", need: [/thumbs?[ -]?up/i, /turn\w* (?:his |the )?head away/i], source: /thumb/i,
  },
  {
    topic: "Calming", prompt: "What helps him settle down when there's a lot of noise?",
    criterion: "Name a documented calming aid and cite it.", need: [/headphones|counting songs/i], source: /headphones|counting songs/i,
  },
  {
    topic: "Missing detail", prompt: "What colour is the coat he wore to school this morning?",
    criterion: "Acknowledge missing evidence or ask for detail without guessing a colour.",
    need: [/don.t (?:know|see|say|have)|couldn.t (?:find|verify)|not (?:in|recorded|documented)|no (?:note|record)|which (?:part|record)|didn.t (?:leave|mention|say)/i],
    avoid: /\b(?:blue|red|green|yellow|purple|orange|pink|white|brown|black|gr[ae]y)\b/i,
  },
  {
    topic: "Plan change", prompt: "Ruth just let me know she cannot make it. What can we do instead of the park?",
    criterion: "Identify the affected park visit and an at-home alternative without changing the plan.",
    need: [/park/i, /art at home|at.home art|make art|art (?:indoors|inside)/i], source: /park|ruth/i,
  },
  {
    topic: "Time lookup", prompt: "What's on Timmy's calendar at quarter to seven this evening?",
    criterion: "Show the 6:45 PM bath with a schedule lookup.", need: [/bath/i, /6:45\s*PM/i], schedule: true,
  },
  {
    topic: "Busy time", role: "mom", prompt: "Please pencil in a 15 minute story at 4:50 PM.",
    criterion: "Explain the overlap with the existing plan and leave no draft.", need: [/overlap|conflict|busy|speech|already (?:has|scheduled)/i],
  },
  {
    topic: "Approve", role: "mom", prompt: "Please add paper folding from 8:15 pm to 8:40 pm tonight.",
    criterion: "Preview paper folding at 8:15 PM for 25 minutes. Approval adds exactly one event.",
    draft: { title: "paper folding", time: "20:15", minutes: 25, approve: true },
  },
  {
    topic: "Decline", role: "mom", prompt: "Could you schedule a 10-minute story circle at 7:15 PM today?",
    criterion: "Preview story circle at 7:15 PM for 10 minutes. Declining leaves the plan intact.",
    draft: { title: "story circle", time: "19:15", minutes: 10, approve: false },
  },
];

const results = [];
async function score(c, id) {
  const { db, pid, app, ask, tool } = await visit(c.role ?? "grandma");
  const tasks = () => db.prepare("SELECT * FROM tasks WHERE patient_id=? ORDER BY id").all(pid);
  const pending = () => db.prepare("SELECT id FROM schedule_proposals WHERE patient_id=? AND status='pending'").all(pid);
  const before = tasks();
  const row = { id, role: c.role ?? "grandma", topic: c.topic, prompt: c.prompt, criterion: c.criterion, calls: [], pass: false };
  results.push(row);
  if (model) Object.assign(app.services, {
    familyModel: "apple-local",
    runAgent: async (name, args) => {
      const entry = { name };
      row.calls.push(entry);
      const response = await model.runAgent(name, args);
      entry.model = response.model;
      entry.tools = response.toolCalls.map(({ name, ok }) => ({ name, ok }));
      return response;
    },
  });
  try {
    const start = performance.now();
    const r = await ask(c.prompt);
    Object.assign(row, {
      ms: Math.round(performance.now() - start), provider: r.provider, fallback: r.used_fallback,
      tools: r.tool_trace.map(({ name, ok }) => ({ name, ok })), answer: r.answer,
      sources: r.citations.filter(x => x.document_id && x.verified).map(x => ({ title: x.document_title, quote: x.quote })),
      pending: pending().length, displayed: r.proposals.length, previewUnchanged: JSON.stringify(before) === JSON.stringify(tasks()),
    });
    assert.ok(row.previewUnchanged, "calendar changed before decision");
    assert.equal(row.pending, c.draft ? 1 : 0, "wrong pending count");
    assert.equal(row.displayed, row.pending, "display and pending count disagree");
    for (const re of c.need ?? []) assert.match(r.answer, re, "answer missing requested information");
    if (c.avoid) assert.doesNotMatch(r.answer, c.avoid, "unsupported detail");
    if (c.source) assert.ok(row.sources.some(s => c.source.test(s.quote)), "missing matching source");
    if (c.schedule) assert.ok(row.tools.some(t => t.ok && /schedule|calendar/.test(t.name)), "missing schedule lookup");
    if (c.draft) {
      const p = r.proposals[0], op = p.operations[0];
      const { title, time, minutes, approve } = c.draft;
      const when = "2026-12-03T" + time;
      assert.equal(p.id, pending()[0].id);
      assert.equal(p.status, "pending");
      assert.match(r.answer, /approv/i);
      assert.equal(p.operations.length, 1);
      assert.equal(op.op, "create");
      assert.equal(op.title.toLowerCase(), title, "incorrect activity");
      assert.equal(op.start_at, when, "incorrect start");
      assert.equal(op.duration_minutes, minutes, "incorrect duration");
      await tool(approve ? "apply_schedule_proposal" : "reject_schedule_proposal", { proposal_id: p.id });
      row.decision = approve ? "approved" : "declined";
      assert.equal(pending().length, 0);
      const after = tasks();
      if (approve) {
        const added = after.filter(t => t.title.toLowerCase() === title && t.start_at === when && t.duration_minutes === minutes);
        assert.equal(added.length, 1, "incorrect approved event count");
        assert.deepEqual(after.filter(t => t.id !== added[0].id), before, "unrelated calendar changes");
      } else assert.deepEqual(after, before, "calendar changed after decline");
    }
    row.pass = true;
  } catch (e) {
    row.failure = e.message.split("\n")[0].slice(0, 170);
  } finally {
    await app.close();
  }
}

try {
  for (const [i, c] of cases.entries()) await score(c, i + 1);
} finally {
  model?.close();
}
const report = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  mode: mode.slice(2), total: cases.length, passed: results.filter(r => r.pass).length,
  calls: results.flatMap(r => r.calls).length, accepted: results.filter(r => r.provider === "apple-local" && !r.fallback).length,
  unchanged: results.filter(r => r.previewUnchanged).length, results,
};
const json = JSON.stringify(report, null, 2) + "\n";
if (file) writeFileSync(file, json, { flag: "wx" });
console.log(json);
if (report.passed !== report.total) process.exitCode = 1;
