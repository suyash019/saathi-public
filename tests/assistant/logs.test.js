import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, otherCaregiver } from "../helpers.js";
import { seedMaya } from "./_seed.js";
import { ruleExtract } from "../../server/assistant/log-processing.js";
import { resolveDatePhrase } from "../../server/assistant/dates.js";

async function maya() {
  const t = await setup();
  const seed = seedMaya(t.db, t.patientId, t.caregiverId);
  const log = async (text, opts = {}) => {
    const r = await t.tool("create_caregiver_log", { text, input_mode: "text" }, opts);
    assert.equal(r.ok, true, JSON.stringify(r.error));
    return r.data;
  };
  return { ...t, ...seed, log };
}

const extractionCount = (db, logId) => db.prepare("SELECT COUNT(*) n FROM log_extractions WHERE log_id = ?").get(logId).n;

test("a routine change updates preferences with the log as the cited source and supersedes the old record", async () => {
  const t = await maya();
  const r = await t.log("From now on Maya wants breakfast at 9 instead of 8.");
  assert.equal(r.log.raw_text, "From now on Maya wants breakfast at 9 instead of 8.");
  assert.equal(r.category, "preference_change");
  assert.equal(r.classified_by, "rules");
  const old = t.db.prepare("SELECT record_status FROM preferences WHERE id = ?").get(`p-bf-${t.patientId}`);
  assert.equal(old.record_status, "superseded");
  const prefs = (await t.tool("get_patient_preferences", { category: "routine" })).data.preferences;
  const bf = prefs.find((p) => p.record_status === "active" && /breakfast/i.test(p.item));
  assert.equal(bf.time_of_day, "09:00");
  assert.equal(bf.origin, "caregiver_log");
  assert.equal(bf.citations.length, 1);
  assert.equal(bf.citations[0].caregiver_log_id, r.log.id);
  assert.equal(bf.citations[0].verified, true);
  // A scheduling follow-up mentions the medications documented relative to breakfast.
  const note = r.actions.find((a) => a.target_table === "scheduling");
  assert.equal(note.action, "flagged");
  assert.equal(note.details.to, "09:00");
  assert.equal(note.details.from, "08:00");
  assert.ok(note.details.affected_medications.some((m) => m.name === "Levothyroxine"));
  assert.equal(extractionCount(t.db, r.log.id), r.actions.length);
  // Medication timing is untouched.
  assert.equal(t.db.prepare("SELECT anchor_offset_minutes FROM medication_schedules WHERE id = ?").get(`ms-levo-${t.patientId}`).anchor_offset_minutes, -30);
});

test("a new food dislike supersedes the matching like", async () => {
  const t = await maya();
  const r = await t.log("Maya doesn't like salmon anymore.");
  assert.equal(r.category, "preference_change");
  assert.equal(t.db.prepare("SELECT record_status FROM preferences WHERE id = ?").get(`p-salmon-${t.patientId}`).record_status, "superseded");
  const dislikes = (await t.tool("get_patient_preferences", { category: "food_dislike" })).data.preferences;
  assert.equal(dislikes.length, 1);
  assert.equal(dislikes[0].item, "salmon");
  assert.equal(dislikes[0].citations[0].caregiver_log_id, r.log.id);
});

test("clinical content creates a discrepancy and never overwrites allergies or medications", async () => {
  const t = await maya();
  const before = t.db.prepare("SELECT COUNT(*) n FROM allergies WHERE patient_id = ?").get(t.patientId).n;
  const a = await t.log("Maya had hives after eating shrimp, I think she's allergic.");
  assert.equal(a.category, "health_observation");
  assert.equal(a.log.status, "needs_review");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM allergies WHERE patient_id = ?").get(t.patientId).n, before);
  const d = (await t.tool("get_open_discrepancies", {})).data.discrepancies;
  assert.equal(d.length, 1);
  assert.equal(d[0].entity_type, "allergy");
  assert.equal(d[0].entity_key, "shrimp");
  assert.equal(d[0].severity, "safety_critical");
  assert.equal(d[0].values[0].citation.verified, true);

  const m = await t.log("The nurse said Maya stopped taking her metformin last week.");
  assert.ok(m.actions.some((x) => x.target_table === "discrepancies" && x.details.clinical_type === "medication"));
  const met = t.db.prepare("SELECT record_status, discontinued_date, sig FROM medications WHERE id = ?").get(`m-met-${t.patientId}`);
  assert.deepEqual({ ...met }, { record_status: "active", discontinued_date: null, sig: "Take 1 tablet by mouth twice daily with breakfast and dinner" });
  const disc = t.db.prepare("SELECT * FROM discrepancies WHERE entity_type = 'medication'").get();
  assert.equal(disc.entity_id, `m-met-${t.patientId}`);
  assert.match(disc.values_json, /Medication List/);

  // Even if a model labels clinical text as a preference, the deterministic guard turns it into a flag.
  const t2 = await maya();
  const { makeContext, executeTool } = await import("../../server/tools/registry.js");
  const stubExtract = async () => ({
    data: {
      category: "preference_change",
      summary: "Dislikes kiwi",
      items: [{ kind: "preference", quote: "allergic to kiwi", preference_category: "food_dislike", item: "kiwi", details: "allergy", new_time: null, previous_time: null, date_text: null, event_time: null, clinical_type: null, incident_type: null, injuries: null, location: null }],
    },
  });
  const ctx = makeContext({ db: t2.db, caregiverId: t2.caregiverId, patientId: t2.patientId, actor: "caregiver", services: { extractStructured: stubExtract } });
  const out = await executeTool("create_caregiver_log", { text: "Maya is allergic to kiwi now." }, ctx);
  assert.equal(out.ok, true);
  assert.equal(out.data.classified_by, "model");
  assert.equal(t2.db.prepare("SELECT COUNT(*) n FROM preferences WHERE item = 'kiwi'").get().n, 0);
  assert.equal(t2.db.prepare("SELECT COUNT(*) n FROM discrepancies WHERE entity_type = 'allergy' AND entity_key = 'kiwi'").get().n, 1);
});

test("an incident log creates a draft report; finalizing is caregiver-only and locks it", async () => {
  const t = await maya();
  const r = await t.log("Maya slipped in the bathroom this morning, small bruise on her left arm.");
  assert.equal(r.category, "incident");
  assert.ok(r.incident_report_id);
  const inc = t.db.prepare("SELECT * FROM incident_reports WHERE id = ?").get(r.incident_report_id);
  assert.equal(inc.status, "draft");
  assert.equal(inc.type, "fall");
  assert.equal(inc.location, "bathroom");
  assert.match(inc.injuries, /bruise on her left arm/);
  assert.equal(inc.source_log_id, r.log.id);
  assert.equal(inc.description, "Maya slipped in the bathroom this morning, small bruise on her left arm.");

  // The assistant may draft and update, but never finalize.
  assert.equal((await t.tool("finalize_incident_report", { incident_id: inc.id }, { actor: "agent:assistant" })).error.code, "tool_not_permitted");
  assert.equal((await t.tool("finalize_incident_report", { incident_id: inc.id })).error.code, "bad_request"); // actions taken missing
  assert.equal((await t.tool("update_incident_report", { incident_id: inc.id, actions_taken: "Helped her sit, applied cold pack, called daughter.", notified: [{ who: "Priya Shah", method: "phone" }] }, { actor: "agent:assistant" })).ok, true);
  const fin = await t.tool("finalize_incident_report", { incident_id: inc.id });
  assert.equal(fin.data.incident_report.status, "final");
  assert.equal((await t.tool("update_incident_report", { incident_id: inc.id, description: "changed afterwards" })).error.code, "conflict");
  assert.equal((await t.tool("create_incident_report", { occurred_at: "2999-01-01T10:00", type: "fall", description: "future event" })).error.code, "bad_request");

  const print = await t.request("GET", `/api/patients/${t.patientId}/incident-reports/${inc.id}/print`);
  assert.equal(print.statusCode, 200);
  assert.match(print.headers["content-security-policy"], /default-src 'none'/);
  assert.match(print.body, /Incident report/);
  assert.match(print.body, /Priya Shah/);
});

test("a visit becomes a schedule proposal (or a scheduling note) dated deterministically", async () => {
  const t = await maya();
  const r = await t.log("Her daughter is visiting next Friday.");
  assert.equal(r.category, "scheduling_consideration");
  const a = r.actions[0];
  assert.ok(["proposed", "flagged"].includes(a.action));
  assert.equal(a.details.title, "Visit from daughter");
  assert.equal(a.details.date, resolveDatePhrase("next Friday", t.today).date);
  if (a.action === "proposed") {
    const p = t.db.prepare("SELECT * FROM schedule_proposals WHERE patient_id = ? AND status = 'pending'").get(t.patientId);
    assert.ok(p, "pending proposal stored");
    assert.match(p.operations_json, /Visit from daughter/);
  }
  // Nothing is added to the schedule without approval.
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM tasks WHERE title LIKE 'Visit%'").get().n, 0);
});

test("keyword rules classify the common entry types", () => {
  const c = (s) => ruleExtract(s).category;
  assert.equal(c("Maya asked if we could call her sister on Sunday afternoon."), "patient_request");
  assert.equal(c("We ran out of dish soap and the kitchen light bulb is broken."), "household");
  assert.equal(c("She told me about her first job at the library."), "conversation");
  assert.equal(c("Maya seemed more tired than usual and ate very little lunch."), "health_observation");
  assert.equal(c("Maya refused her metformin this evening."), "health_observation");
  assert.equal(ruleExtract("Maya refused her metformin this evening.", { medNames: ["Metformin"] }).items[0].clinical_type, "medication");
  assert.equal(c("Quiet afternoon."), "general_note");
  assert.equal(c("Maya loves jazz on the radio."), "preference_change");
  assert.equal(ruleExtract("Maya loves jazz on the radio.").items[0].preference_category, "entertainment");
});

test("logs are retrievable by date and category and stay with their patient", async () => {
  const t = await maya();
  await t.log("Maya doesn't like salmon anymore.");
  await t.log("We ran out of dish soap.");
  const all = (await t.tool("retrieve_caregiver_logs", {})).data;
  assert.equal(all.count, 2);
  const pref = (await t.tool("retrieve_caregiver_logs", { category: "preference_change" })).data;
  assert.equal(pref.count, 1);
  assert.ok(pref.logs[0].extractions.length >= 1);
  const past = (await t.tool("retrieve_caregiver_logs", { start: "2020-01-01", end: "2020-01-31" })).data;
  assert.equal(past.count, 0);
  const other = otherCaregiver(t.db);
  const r = await t.tool("retrieve_caregiver_logs", {}, { patientId: other.patientId });
  assert.equal(r.error.code, "not_found");
});

test("doctor and family reports are printable, cited, escaped and access-checked", async () => {
  const t = await maya();
  await t.log("Maya seemed more tired than usual <script>alert(1)</script>.");
  const rep = await t.tool("generate_patient_report", { audience: "doctor" });
  assert.equal(rep.ok, true);
  assert.equal(rep.data.counts.log_entries, 1);
  const html = await t.request("GET", rep.data.url);
  assert.equal(html.statusCode, 200);
  assert.match(html.headers["content-type"], /text\/html/);
  assert.doesNotMatch(html.body, /<script>alert/);
  assert.match(html.body, /&lt;script&gt;/);
  assert.match(html.body, /Medication List, p\. 2/);
  assert.match(html.body, /Levothyroxine/);
  assert.match(html.body, /no diagnosis/i);
  const fam = await t.tool("generate_patient_report", { audience: "family", start: t.today, end: t.today });
  const famHtml = (await t.request("GET", fam.data.url)).body;
  assert.match(famHtml, /Family update/);
  // Another caregiver cannot open it.
  const other = otherCaregiver(t.db);
  assert.equal((await t.request("GET", `/api/patients/${other.patientId}/reports/${rep.data.report_id}`)).statusCode, 404);
  assert.equal((await t.tool("generate_patient_report", { audience: "doctor", start: "2026-02-01", end: "2026-01-01" })).error.code, "bad_request");
});
