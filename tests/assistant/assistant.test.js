import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, otherCaregiver } from "../helpers.js";
import { seedMaya, scriptedRunAgent } from "./_seed.js";
import { makeContext, executeTool, toolsForAgent } from "../../server/tools/registry.js";
import { handleAssistantMessage } from "../../server/assistant/orchestrator.js";
import { detectEmergency } from "../../server/assistant/emergency.js";
import { appendMessage, getConversation } from "../../server/assistant/conversation.js";
import { AGENTS } from "../../server/llm/agents.js";

async function maya(opts) {
  const t = await setup(opts);
  // These tests cover the full-tool assistant path (server/assistant/orchestrator.js), which the backend
  // keeps for legacy primary_caregiver rows; new accounts are parents and get the family assistant.
  t.db.prepare("UPDATE caregiver_patients SET role = 'primary_caregiver' WHERE caregiver_id = ?").run(t.caregiverId);
  const seed = seedMaya(t.db, t.patientId, t.caregiverId);
  const ask = async (text, extra = {}) => {
    const r = await t.request("POST", `/api/patients/${extra.patientId ?? t.patientId}/assistant/messages`, { text, mode: extra.mode ?? "text", page: extra.page ?? { path: "/" } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  return { ...t, ...seed, ask };
}

test("conversations are isolated per caregiver and patient", async () => {
  const t = await maya({ patients: 2 });
  await t.ask("What is Maya allergic to?");
  await t.ask("Any upcoming appointments?", { patientId: t.patientIds[1] });
  const a = (await t.request("GET", `/api/patients/${t.patientIds[0]}/assistant/conversation`)).json();
  const b = (await t.request("GET", `/api/patients/${t.patientIds[1]}/assistant/conversation`)).json();
  assert.equal(a.messages.length, 2);
  assert.equal(b.messages.length, 2);
  assert.match(a.messages[0].text, /allergic/);
  assert.match(b.messages[0].text, /appointments/);
  assert.notEqual(a.conversation_id, b.conversation_id);
  // Another caregiver's patient is unreachable through the assistant routes.
  const other = otherCaregiver(t.db);
  assert.equal((await t.request("GET", `/api/patients/${other.patientId}/assistant/conversation`)).statusCode, 404);
  assert.equal((await t.request("POST", `/api/patients/${other.patientId}/assistant/messages`, { text: "hello" })).statusCode, 404);
  // The model only ever sees history from the active patient's conversation.
  const calls = [];
  t.app.services.runAgent = scriptedRunAgent({ assistant: { text: "Noted." } }, calls);
  await t.ask("And her contacts?", { patientId: t.patientIds[1] });
  const history = calls[0].history.map((h) => h.content).join("\n");
  assert.match(history, /appointments/);
  assert.doesNotMatch(history, /allergic/);
  // Reset starts a fresh conversation for that patient only.
  assert.equal((await t.request("POST", `/api/patients/${t.patientIds[1]}/assistant/reset`)).statusCode, 200);
  assert.equal((await t.request("GET", `/api/patients/${t.patientIds[1]}/assistant/conversation`)).json().messages.length, 0);
  assert.equal((await t.request("GET", `/api/patients/${t.patientIds[0]}/assistant/conversation`)).json().messages.length, 2);
});

test("with a model, open-ended messages go to it; shift questions, guards and emergencies stay with the rules", async () => {
  const t = await maya();
  const calls = [];
  t.app.services.runAgent = scriptedRunAgent({ assistant: { text: "MODEL ANSWER" } }, calls);
  // Clearly unrelated tasks (trivia, poems, code) are declined by the content check, before any model.
  const trivia = await t.ask("What's the capital of France?");
  assert.equal(calls.length, 0, "trivia never reaches the model");
  assert.match(trivia.answer, /not something I can help with/);
  // Rules can only park these (out of scope, a note, help, unclear): the model gets a chance.
  const open = await t.ask("Can you book me a flight?");
  assert.equal(calls.length, 1, "out-of-scope text goes to the model when one is available");
  assert.match(open.answer, /MODEL ANSWER/);
  // Shift questions are still answered by deterministic code.
  await t.ask("What's next?");
  assert.equal(calls.length, 1, "what's next never reaches the model");
  // Guards and emergencies run before the model, whatever the intent.
  const dose = await t.ask("Can I give her an extra dose of her medicine tonight?");
  assert.equal(calls.length, 1, "a medicine change is refused before any model");
  assert.match(dose.answer, /exactly as the family documented it|only .* can change/i);
  await t.ask("She collapsed and isn't breathing");
  assert.equal(calls.length, 1, "an emergency never reaches the model");
});

test("emergency detection bypasses the model and returns 911 guidance with emergency contacts", async () => {
  const t = await maya();
  const calls = [];
  t.app.services.runAgent = scriptedRunAgent({ assistant: { text: "MODEL WAS CALLED" } }, calls);
  const r = await t.ask("Maya fell in the bathroom and hit her head, she's bleeding");
  assert.equal(calls.length, 0, "the model must not be called for an emergency");
  assert.match(r.answer, /Call 911 now/);
  assert.match(r.answer, /Priya Shah/);
  assert.match(r.answer, /tel:5550102/);
  assert.match(r.answer, /Penicillin/); // allergies for the paramedics
  assert.equal(r.emergency.level, "emergency");
  assert.equal(r.provider, "rules");
  assert.ok(r.citations.some((c) => c.document_id === t.docId), "contact is cited");
  for (const s of ["She can't breathe", "Maya is unresponsive", "she has chest pain right now", "her throat is swelling after the shrimp", "Maya is missing"])
    assert.equal(detectEmergency(s, { names: ["Maya"] })?.level, "emergency", s);
  for (const s of ["How do I prevent falls?", "She fell asleep after lunch", "No chest pain today", "What is missing from the schedule?", "Maya's daughter is visiting next Friday"])
    assert.equal(detectEmergency(s, { names: ["Maya"] }), null, s);
  // A question about an emergency still gets the safety block, then a normal answer.
  const q = await t.ask("What should I do if she has chest pain?");
  assert.match(q.answer, /If this is happening now, call 911/);
  assert.equal(calls.length, 1);
});

test("no-model fallback answers the core caregiver questions from tools with citations", async () => {
  const t = await maya();
  const meds = await t.ask("What medications does Maya take before breakfast?");
  assert.equal(meds.used_fallback, true);
  assert.match(meds.answer, /Levothyroxine/);
  assert.doesNotMatch(meds.answer, /Metformin/);
  assert.ok(meds.citations.some((c) => c.verified && c.page === 2 && /before breakfast/.test(c.quote)));

  const peanut = await t.ask("Can Maya eat peanut butter toast?");
  assert.match(peanut.answer, /No/);
  assert.match(peanut.answer, /Peanuts/);
  assert.ok(peanut.citations.length > 0);
  const oats = await t.ask("Can Maya eat oatmeal with berries?");
  assert.match(oats.answer, /no recorded allergy/i);
  assert.match(oats.answer, /carbohydrate/);
  assert.doesNotMatch(oats.answer, /\bsafe\b(?! approval)/i);

  const ex = await t.ask("What exercises is Maya supposed to do today?");
  assert.match(ex.answer, /Sit-to-stand/);
  assert.match(ex.answer, /15:00/);
  assert.ok(ex.citations.some((c) => /Sit-to-stand/.test(c.quote)));

  const phone = await t.ask("What is Maya's daughter's phone number?");
  assert.match(phone.answer, /Priya Shah/);
  assert.match(phone.answer, /555-0102/);
  assert.ok(phone.citations.length === 1);

  const where = await t.ask("Show me where the doctor prescribed this exercise", { page: { path: "/therapy" } });
  assert.match(where.answer, /Medication List, p\. 2/);
  assert.ok(where.citations.some((c) => c.url === `/documents/${t.docId}?page=2`));

  const sched = await t.ask("What's on today's schedule?");
  assert.match(sched.answer, /10:00 AM\*\* · Laundry[\s\S]*3:00 PM\*\* · Sit-to-stand exercises/);
  const allergies = await t.ask("What allergies does Maya have?");
  assert.match(allergies.answer, /Penicillin/);
  const appts = await t.ask("Any upcoming appointments?");
  assert.match(appts.answer, /Primary care follow-up/);

  const move = await t.ask("Move laundry to tomorrow afternoon");
  assert.match(move.answer, /approval|Scheduling changes aren't available/);
  if (/approval/.test(move.answer)) {
    assert.equal(move.proposals.length, 1);
    assert.equal(move.proposals[0].status, "pending");
    // Nothing moved until the caregiver approves.
    assert.equal(t.db.prepare("SELECT start_at FROM tasks WHERE id = ?").get(`t-laundry-${t.patientId}`).start_at, `${t.today}T10:00`);
  }

  const logged = await t.ask("Log that Maya wants to start eating breakfast later in the morning");
  assert.match(logged.answer, /Saved to the caregiver log/);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM caregiver_logs WHERE patient_id = ?").get(t.patientId).n, 1);

  const unknown = await t.ask("What did the neighbor say about the fence?");
  // Nothing in the notes covers it: say what is missing, don't guess, point to the family.
  assert.match(unknown.answer, /Maya's notes don't mention .*\*\*fence\*\*.*I won't guess/);
  assert.match(unknown.answer, /Ask the family/);
  assert.ok(!unknown.tool_trace.some(tool => tool.name === "search_patient_documents"));
  const guide = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "Show my options", shortcut: "help" });
  assert.match(guide.json().answer, /nothing changes until you approve it/);
  const intro = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "Introduce this person", shortcut: "profile" });
  assert.ok(intro.json().tool_trace.some(tool => tool.name === "get_patient_preferences"));
  assert.match(intro.json().answer, /Maya/);
});

test("consult_agent is limited to the central assistant and specialists cannot consult further", async () => {
  const t = await maya();
  const ctx = (actor, services = {}) => makeContext({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, actor, services });
  // Not exposed to specialists or the UI.
  assert.equal((await executeTool("consult_agent", { agent: "therapy", request: "list exercises" }, ctx("agent:scheduling"))).error.code, "tool_not_permitted");
  assert.equal((await executeTool("consult_agent", { agent: "therapy", request: "list exercises" }, ctx("caregiver"))).error.code, "tool_not_permitted");
  assert.ok(!toolsForAgent("therapy").some((x) => x.name === "consult_agent"));
  // Without a model it fails clearly.
  assert.equal((await executeTool("consult_agent", { agent: "therapy", request: "list exercises" }, ctx("agent:assistant"))).error.code, "llm_unavailable");
  // Depth guard even for the assistant identity inside a specialist run.
  const deep = await executeTool("consult_agent", { agent: "therapy", request: "x x x" }, ctx("agent:assistant", { runAgent: async () => ({ text: "", toolCalls: [] }), turn: { depth: 1 } }));
  assert.equal(deep.error.code, "depth_limit");

  // Full path with a scripted model: assistant -> therapy specialist, which tries to consult again.
  const calls = [];
  t.app.services.runAgent = scriptedRunAgent(
    {
      assistant: { calls: [{ name: "consult_agent", input: { agent: "therapy", request: "Which exercises are prescribed?" } }], text: "Maya's plan has Sit-to-stand, 2 sets of 10." },
      therapy: {
        calls: [
          { name: "get_patient_profile", input: {} },
          { name: "consult_agent", input: { agent: "scheduling", request: "nested" } },
        ],
        text: "Sit-to-stand",
      },
    },
    calls,
  );
  const r = await t.ask("What exercises does Maya do?");
  assert.deepEqual(
    calls.map((c) => c.name),
    ["assistant", "therapy"],
  );
  const nested = r.tool_trace.find((x) => x.name === "therapy › consult_agent");
  assert.ok(nested && nested.ok === false, "specialist's consult attempt is refused");
  assert.ok(r.tool_trace.some((x) => x.name === "consult_agent" && x.ok));
  assert.equal(calls[1].services.turn.depth, 1);
});

test("the assistant cannot call caregiver-only tools", async () => {
  const t = await maya();
  const inc = await t.tool("create_incident_report", { occurred_at: `${t.today}T09:00`, type: "fall", description: "Found on the floor", actions_taken: "Helped up" });
  assert.equal(inc.ok, true);
  const calls = [];
  t.app.services.runAgent = scriptedRunAgent(
    {
      assistant: {
        calls: [
          { name: "finalize_incident_report", input: { incident_id: inc.data.incident_report.id } },
          { name: "resolve_discrepancy", input: { discrepancy_id: "x", resolution: "resolved", note: "assistant decided" } },
        ],
        text: "Done.",
      },
    },
    calls,
  );
  const r = await t.ask("Finalize the incident report");
  assert.ok(r.tool_trace.every((x) => x.ok === false));
  assert.equal(t.db.prepare("SELECT status FROM incident_reports WHERE id = ?").get(inc.data.incident_report.id).status, "draft");
  for (const name of ["finalize_incident_report", "resolve_discrepancy"]) assert.ok(!toolsForAgent("assistant").some((x) => x.name === name), name);
});

test("model path: context in the user message, stable system prompt, citations and proposals collected", async () => {
  const t = await maya();
  const calls = [];
  t.app.services.runAgent = scriptedRunAgent(
    {
      assistant: {
        calls: [{ name: "get_emergency_contacts", input: {} }, { name: "get_patient_allergies", input: {} }],
        text: "Priya Shah (daughter) is at 555-0102 (Medication List, p. 2).",
      },
    },
    calls,
  );
  const r = await t.ask("Who should I call?", { page: { path: "/medications", label: "Medications" }, mode: "voice" });
  assert.equal(r.used_fallback, false);
  assert.equal(r.provider, "stub");
  assert.match(calls[0].user, /<context>[\s\S]*Local date and time: \w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  assert.match(calls[0].user, /Screen: Medications \(\/medications\)/);
  assert.match(calls[0].user, /Reply mode: voice/);
  assert.doesNotMatch(AGENTS.assistant.system, /\d{4}-\d{2}-\d{2}/, "no date in the cached system prompt");
  assert.match(AGENTS.assistant.system, /search_patient_documents/);
  // Only the contact mentioned in the answer is cited (not every allergy).
  assert.ok(r.citations.length >= 1);
  assert.ok(r.citations.every((c) => /Priya/.test(c.quote)));
  assert.deepEqual(
    r.tool_trace.map((x) => x.name),
    ["get_emergency_contacts", "get_patient_allergies"],
  );

  // Proposals created during the turn come back for approve/reject.
  t.db
    .prepare("INSERT INTO schedule_proposals(id, patient_id, caregiver_id, created_by, reason, status, operations_json, created_at) VALUES ('prop-1', ?, ?, 'agent:scheduling', 'test', 'pending', '[]', ?)")
    .run(t.patientId, t.caregiverId, "2000-01-01T00:00:00.000Z");
  t.app.services.runAgent = async (name, args) => {
    args.db
      .prepare("INSERT INTO schedule_proposals(id, patient_id, caregiver_id, created_by, reason, status, operations_json, created_at) VALUES ('prop-2', ?, ?, 'agent:scheduling', 'Move laundry', 'pending', ?, ?)")
      .run(args.patientId, args.caregiverId, JSON.stringify([{ op: "move", task_id: "t", start_at: "2026-01-01T14:00" }]), new Date().toISOString());
    return { text: "I prepared a change for your approval.", toolCalls: [], provider: "stub" };
  };
  // Core requests ("move laundry to …") are answered deterministically; this one is left to the model.
  const p = await t.ask("Could the laundry go somewhere better?");
  assert.deepEqual(
    p.proposals.map((x) => x.id),
    ["prop-2"],
  );
});

test("earlier assistant replies are never treated as patient facts", async () => {
  const t = await maya();
  // A previous (wrong) assistant statement sits in the conversation history.
  const conv = getConversation(t.db, t.caregiverId, t.patientId, { create: true });
  appendMessage(t.db, conv.id, "user", "Does Maya have other allergies?");
  appendMessage(t.db, conv.id, "assistant", "Maya is allergic to shellfish.");
  const save = await t.ask("Save that to the log");
  assert.match(save.answer, /own words/);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM caregiver_logs").get().n, 0);
  const allergies = await t.ask("What is Maya allergic to?");
  assert.doesNotMatch(allergies.answer, /shellfish/i);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM allergies WHERE patient_id = ? AND lower(substance) LIKE '%shellfish%'").get(t.patientId).n, 0);

  // A model that tries to log the earlier reply instead of the caregiver's words is refused.
  t.app.services.runAgent = scriptedRunAgent({ assistant: { calls: [{ name: "create_caregiver_log", input: { text: "Maya is allergic to shellfish and should avoid crab and lobster." } }], text: "Logged." } });
  const r = await t.ask("Yes, please add it to the log");
  assert.equal(r.tool_trace[0].ok, false);
  assert.match(r.tool_trace[0].summary, /caregiver's own words/);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM caregiver_logs").get().n, 0);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies").get().n, 0);
  // The caregiver's own words are accepted.
  t.app.services.runAgent = scriptedRunAgent({ assistant: { calls: [{ name: "create_caregiver_log", input: { text: "Maya does not like salmon anymore" } }], text: "Logged." } });
  const ok = await t.ask("Log that Maya does not like salmon anymore");
  assert.equal(ok.tool_trace[0].ok, true);
});

test("caregiver preferences are remembered about the caregiver, not the patient", async () => {
  const t = await maya();
  const r = await t.ask("Please call me Jo");
  assert.match(r.answer, /call you Jo/);
  const view = (await t.request("GET", `/api/patients/${t.patientId}/assistant/conversation`)).json();
  assert.equal(view.caregiver_preferences.preferred_name, "Jo");
  const bad = await t.tool("remember_caregiver_preference", { key: "allergy", value: "peanuts" });
  assert.equal(bad.error.code, "invalid_input");
  const voice = await t.tool("remember_caregiver_preference", { key: "voice_replies", value: "sometimes" });
  assert.equal(voice.error.code, "bad_request");
  const ctxTool = await t.tool("get_current_context", {}, { actor: "agent:assistant" });
  assert.equal(ctxTool.data.caregiver.preferred_name, "Jo");
  assert.match(ctxTool.data.local_date, /^\d{4}-\d{2}-\d{2}$/);
});

test("messages can stream progress as Server-Sent Events", async () => {
  const t = await maya();
  const r = await t.app.inject({
    method: "POST",
    url: `/api/patients/${t.patientId}/assistant/messages`,
    payload: { text: "What medications does Maya take before breakfast?", page: "/medications" },
    headers: { cookie: t.cookie, "x-requested-with": "caregiver-app", accept: "text/event-stream" },
  });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers["content-type"], /text\/event-stream/);
  const events = r.body
    .split("\n\n")
    .filter(Boolean)
    .map((c) => ({ event: c.match(/^event: (.*)$/m)?.[1], data: c.match(/^data: (.*)$/m)?.[1] }));
  assert.ok(events.some((e) => e.event === "tool_call"));
  const done = events.find((e) => e.event === "done");
  assert.ok(done);
  assert.match(JSON.parse(done.data).answer, /Levothyroxine/);
});
