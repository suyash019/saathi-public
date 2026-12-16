import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setup } from "../helpers.js";
import { generateBriefing, phrasingIsFaithful, FOOTER } from "../../server/notifications/briefings.js";
import { insertTask, insertMedication, insertAppointment, insertDiscrepancy, nyTime, MISSED_DOSE_ADVICE } from "./fixtures.js";

function seedDay(db, patientId) {
  const med = insertMedication(db, patientId, { name: "Metformin", strength: "500 mg", dose: "1 tablet", food_instructions: "with meals" });
  const disputed = insertMedication(db, patientId, { name: "Warfarin", strength: "5 mg", record_status: "conflict" });
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T08:00", linked_table: "medications", linked_id: med, status: "completed" });
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T18:00", linked_table: "medications", linked_id: med });
  insertTask(db, { patientId, category: "medication", title: "Warfarin 5 mg", start_at: "2026-12-01T17:00", linked_table: "medications", linked_id: disputed, status: "missed" });
  insertTask(db, { patientId, category: "therapy", title: "Seated marching", start_at: "2026-12-01T11:00", duration: 20 });
  const appt = insertAppointment(db, patientId, { title: "Cardiology follow-up", starts_at: "2026-12-01T14:00" });
  insertTask(db, { patientId, category: "appointment", title: "Cardiology follow-up", start_at: "2026-12-01T14:00", duration: 60, linked_table: "appointments", linked_id: appt });
  insertTask(db, { patientId, category: "household", title: "Laundry", start_at: "2026-12-01T21:30", constraint: "flexible" });
  insertTask(db, { patientId, category: "personal_care", title: "Evening hygiene", start_at: "2026-11-30T20:00" }); // yesterday, never recorded
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-02T08:00", linked_table: "medications", linked_id: med });
  insertAppointment(db, patientId, { title: "Lab draw", starts_at: "2026-12-03T09:15", provider_name: null, location: "Quest lab" });
  const plan = randomUUID();
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO meal_plans(id, patient_id, week_start, status, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(plan, patientId, "2026-11-30", "active", ts, ts);
  db.prepare("INSERT INTO meal_plan_items(id, meal_plan_id, patient_id, date, meal, title, created_at) VALUES (?,?,?,?,?,?,?)").run(randomUUID(), plan, patientId, "2026-12-01", "breakfast", "Steel-cut oats with berries", ts);
  insertDiscrepancy(db, patientId);
}

test("morning briefing uses the deterministic template in mock mode and is stored once per day", async () => {
  const { db, caregiverId, patientId } = await setup();
  seedDay(db, patientId);
  const b = await generateBriefing({ db, caregiverId, patientId, kind: "morning", date: "2026-12-01", now: nyTime("2026-12-01T07:00") });
  assert.equal(b.generated_by, "template");
  assert.equal(b.uses_template, true);
  const md = b.content_md;
  for (const s of ["## Morning briefing for Patient 1", "### Appointments today", "2:00 PM: Cardiology follow-up with Dr. Imani Rao at Riverside Clinic", "### Medications today", "8:00 AM, 6:00 PM: Metformin 500 mg, 1 tablet (documented: with meals)", "Warfarin 5 mg", "disputed between sources", "### Physical therapy", "11:00 AM: Seated marching", "### Planned meals", "Breakfast: Steel-cut oats with berries", "### Still open from the last two days", "Evening hygiene", "**Safety-critical:**", "### Later this week", "Lab draw", FOOTER]) {
    assert.ok(md.includes(s), `missing: ${s}\n---\n${md}`);
  }
  assert.doesNotMatch(md, MISSED_DOSE_ADVICE);

  const again = await generateBriefing({ db, caregiverId, patientId, kind: "morning", date: "2026-12-01", now: nyTime("2026-12-01T07:30") });
  assert.equal(again.id, b.id);
  assert.equal(again.fresh, false);
  const refreshed = await generateBriefing({ db, caregiverId, patientId, kind: "morning", date: "2026-12-01", refresh: true, now: nyTime("2026-12-01T07:40") });
  assert.equal(refreshed.fresh, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM briefings").get().n, 1);
});

test("end-of-day summary covers completed, missed, still open, later tonight and tomorrow", async () => {
  const { db, caregiverId, patientId } = await setup();
  seedDay(db, patientId);
  const b = await generateBriefing({ db, caregiverId, patientId, kind: "evening", date: "2026-12-01", now: nyTime("2026-12-01T20:00") });
  const md = b.content_md;
  for (const s of ["## End-of-day summary", "**Completed:** 1 of 6 tasks.", "### Completed", "### Missed, refused or skipped (as recorded)", "5:00 PM: Warfarin 5 mg (missed)", "### Still open (outcome unconfirmed)", "6:00 PM: Metformin 500 mg", "### Later tonight", "9:30 PM: Laundry", "### Upcoming appointments", "Lab draw", "### Tomorrow (Wednesday, December 2)", "8:00 AM: Metformin 500 mg", FOOTER]) {
    assert.ok(md.includes(s), `missing: ${s}\n---\n${md}`);
  }
  assert.match(md, /contact the prescriber or pharmacist/);
  assert.doesNotMatch(md, MISSED_DOSE_ADVICE);
});

test("generate_daily_briefing and get_briefings tools work for the UI and the monitor agent", async () => {
  const { db, patientId, request, tool } = await setup();
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T08:00" });
  const r = await request("POST", `/api/patients/${patientId}/tools/generate_daily_briefing`, { kind: "morning", date: "2026-12-01" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().data.briefing.kind, "morning");
  const agent = await tool("generate_daily_briefing", { kind: "evening", date: "2026-12-01" }, { actor: "agent:monitor" });
  assert.equal(agent.ok, true);
  const list = await tool("get_briefings", {}, { actor: "agent:assistant" });
  assert.equal(list.data.briefings.length, 2);
  const bad = await tool("generate_daily_briefing", { kind: "weekly" });
  assert.equal(bad.error.code, "invalid_input");
});

test("model phrasing is accepted only when it adds no new times", () => {
  const template = `## Morning briefing\n- 8:00 AM: Metformin 500 mg\n- 2:00 PM: Cardiology\n\n${FOOTER}`;
  assert.equal(phrasingIsFaithful(template, "## Today\n- 8:00 AM Metformin 500 mg\n- 2:00 PM cardiology visit\nAll from the schedule."), true);
  assert.equal(phrasingIsFaithful(template, "## Today\n- 8:00 AM Metformin 500 mg\n- 9:00 PM take a missed dose if forgotten, from the schedule."), false);
  assert.equal(phrasingIsFaithful(template, "short"), false);
});
