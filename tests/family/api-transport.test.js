// Exercises the installed SDK and real app route. A local HTTP fixture supplies
// the provider responses. No external API, model quality or paid usage here.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

test("API mode routes social, family, calendar and fallback turns through the expected paths", async ctx => {
  const requests = [];
  const replies = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, body: JSON.parse(body) });
    const content = replies.shift();
    if (content?.status) {
      res.writeHead(content.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: {
        type: content.status === 429 ? "rate_limit_error" : "billing_error",
        message: "Provider information", details: content.code ? { error_code: content.code } : {},
      } }));
      return;
    }
    res.writeHead(content ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify(content ? {
      id: "msg_fixture", type: "message", role: "assistant", model: "local-fixture",
      content, stop_reason: content[0].type === "tool_use" ? "tool_use" : "end_turn",
      usage: { input_tokens: 100, output_tokens: 12 },
    } : { type: "error", error: { type: "api_error", message: "Temporary outage" } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  ctx.after(() => server.close());
  Object.assign(process.env, {
    CAREGIVER_SKIP_DOTENV: "1", LLM_PROVIDER: "auto", EMBEDDINGS_PROVIDER: "local",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
    ANTHROPIC_API_KEY: "local-fixture-only", SAATHI_DEMO_NOW: "2026-12-03T16:05",
    SAATHI_PRIVATE_DEMO: "1", SAATHI_OFFLINE: "1", DEFAULT_TIMEZONE: "America/New_York",
  });
  const { visit } = await import("./_visit.js");
  const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
  useTempDocumentsDir();
  const { config } = await import("../../server/config.js");
  assert.equal(config.llm.baseUrl, process.env.ANTHROPIC_BASE_URL);
  const { app, send, ask, db, pid } = await visit();
  ctx.after(() => app.close());
  const state = await send("assistant/conversation");
  assert.equal(state.llm.mode, "api");
  assert.equal(state.llm.available, true);
  const hello = await ask("how are you");
  assert.match(hello.answer, /Thanks for asking/);
  assert.deepEqual(hello.tool_trace, []);
  const status = await ask("Which model are you using?");
  assert.match(status.answer, /Claude is configured/);
  assert.deepEqual(status.tool_trace, []);
  assert.equal(requests.length, 0);

  replies.push([{ type: "text", text: '{"kind":"facts","ids":[1]}' }]);
  const day = await ask("how is Timmy doing today");
  assert.equal(requests.length, 1);
  assert.match(requests[0].path, /^\/v1\/messages\b/);
  assert.match(requests[0].body.messages.at(-1).content, /laughed a lot in music/);
  assert.equal(day.provider, "api", day.answer);
  assert.equal(day.model, "local-fixture");
  assert.match(day.brief.lead, /laughed a lot in music/);
  assert.ok(day.citations.some(c => c.verified && c.url));

  const count = () => db.prepare("SELECT COUNT(*) n FROM tasks WHERE patient_id=?").get(pid).n;
  const before = count();
  const text = "Add painting at 8 PM for 20 minutes.";
  replies.push([{ type: "tool_use", id: "tool_demo", name: "draft_today_event", input: { action: "add", title: "painting", start: "20:00", duration_minutes: 20 } }]);
  const preview = await ask(text);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.messages.length, 1);
  assert.deepEqual(JSON.parse(requests[1].body.messages[0].content), { today: "2026-12-03", local_time: "16:05", request: text });
  assert.deepEqual(requests[1].body.tools.map(t => t.name).sort(), [
    "detect_schedule_conflicts", "draft_today_event", "find_available_time_slots", "get_schedule", "plan_after_delay",
  ]);
  assert.equal(preview.provider, "api", preview.answer);
  assert.equal(preview.proposals.length, 1);
  assert.equal(count(), before);

  const fallback = await ask("Anything I should know before the speech call?");
  assert.equal(requests.length, 3, "one failed call, no automatic retries");
  assert.equal(fallback.provider, "rules");
  assert.ok(fallback.used_fallback);
  assert.match(fallback.answer, /Speech therapy/);
  assert.match(fallback.notice, /^Model offline\./);

  for (const status of [402, 429]) {
    replies.push({ status });
    const ambiguous = await ask("How is Timmy doing today?");
    assert.match(ambiguous.notice, /^Model offline\./);
    assert.doesNotMatch(ambiguous.answer, /API credit limit|Provider information/);
  }
  assert.equal(requests.length, 5);
  replies.push({ status: 429, code: "enforced_spend_limit_reached" });
  const limit = await ask("How is Timmy doing today?");
  assert.equal(limit.answer, "API credit limit reached. No more model calls available.");
  assert.equal(limit.fallback_reason, "credit_limit");
  assert.equal((await ask("Is the model working?")).answer, limit.answer);
  assert.equal(requests.length, 6);
  const again = await ask("Please add singing at 9 pm for 30 minutes.");
  assert.equal(again.answer, limit.answer);
  assert.deepEqual(again.proposals, []);
  assert.equal(count(), before);
  assert.equal(requests.length, 6, "no repeated requests during the credit cooldown");
  assert.match((await ask("How are you?")).answer, /Thanks for asking/);
  assert.equal(requests.length, 6);
  const later = Date.now() + 61_000;
  ctx.mock.method(Date, "now", () => later);
  replies.push([{ type: "text", text: '{"kind":"facts","ids":[1]}' }]);
  assert.equal((await ask("How is he doing today?")).provider, "api");
  assert.equal(requests.length, 7);

  const tour = "Could you give me the quick tour of this app?";
  replies.push([{ type: "text", text: '{"topic":"examples"}' }]);
  const guide = await ask(tour);
  assert.equal(requests.length, 8);
  assert.equal(guide.provider, "api");
  assert.match(guide.answer, /What’s left today/);
  assert.equal(requests[7].body.tools, undefined);
  assert.deepEqual(requests[7].body.messages, [{ role: "user", content: tour }]);
  assert.doesNotMatch(JSON.stringify(requests[7].body.system), /Timmy|Miller|Lena|baclofen/i);

  replies.push([{ type: "tool_use", id: "tool_reading", name: "draft_today_event",
    input: { action: "add", title: "reading", duration_minutes: 20, relation: "after", anchor: "Dinner" } }]);
  const combined = await ask("When is dinner? Fit in 20 minutes of reading after it.");
  assert.equal(requests.length, 9);
  const request = JSON.parse(requests[8].body.messages.at(-1).content);
  assert.equal(request.request, "Fit in 20 minutes of reading after it.");
  assert.deepEqual(request.reference, { relation: "after", title: "Dinner" });
  assert.equal(combined.provider, "api");
  assert.equal(combined.proposals.length, 1);
  assert.equal(combined.proposals[0].operations[0].start_at, "2026-12-03T19:05");
  assert.match(combined.brief.lead, /6:00 PM.*7:05 PM/);
  assert.equal(count(), before);
});
