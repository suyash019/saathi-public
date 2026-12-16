import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { newId } from "../../server/lib/util.js";
import { createCitation, linkFact } from "../../server/lib/citations.js";
import {
  computeQuantity,
  getMedicationRow,
  medicationOccurrences,
  recordInventoryCount,
  recordMedicationStatus,
  recordPrnDose,
  refillPrediction,
} from "../../server/care/medications.js";

const NOW = new Date().toISOString();
const DAY = "2025-03-10"; // a past date so recording is never "in the future"

function addMed(db, patientId, fields = {}) {
  const id = newId();
  const row = {
    id,
    patient_id: patientId,
    name: "Metformin 500 mg tablet",
    strength: "500 mg",
    dose: "500 mg (1 tablet)",
    route: "by mouth",
    frequency_text: "twice daily with breakfast and supper",
    sig: "Take 1 tablet by mouth twice daily with breakfast and supper.",
    food_instructions: "Take with food.",
    prn: 0,
    quantity_dispensed: 60,
    quantity_unit: "tablets",
    units_per_dose: 1,
    refills_remaining: 2,
    last_fill_date: "2025-03-01",
    start_date: "2024-01-01",
    record_status: "active",
    created_at: NOW,
    updated_at: NOW,
    ...fields,
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO medications(${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c]));
  return id;
}

function addSchedule(db, patientId, medicationId, fields) {
  const id = newId();
  const row = { id, medication_id: medicationId, patient_id: patientId, documented: 1, created_at: NOW, ...fields };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO medication_schedules(${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c]));
  return id;
}

function addTask(db, patientId, medicationId, startAt) {
  const id = newId();
  db.prepare(
    `INSERT INTO tasks(id, patient_id, category, title, start_at, duration_minutes, constraint_type, linked_table, linked_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, patientId, "medication", "Metformin", startAt, 5, "hard", "medications", medicationId, NOW, NOW);
  return id;
}

test("medication schedule comes only from documented times; PRN and discontinued medications are not scheduled", async () => {
  const { db, patientId, tool } = await setup();
  const met = addMed(db, patientId);
  addSchedule(db, patientId, met, { time_of_day: "08:00" });
  addSchedule(db, patientId, met, { time_of_day: "18:00" });
  const gli = addMed(db, patientId, { name: "Glipizide 5 mg tablet", frequency_text: "once daily 30 minutes before breakfast" });
  addSchedule(db, patientId, gli, { meal_anchor: "breakfast", anchor_offset_minutes: -30 });
  db.prepare("INSERT INTO preferences(id, patient_id, category, item, time_of_day, created_at, updated_at) VALUES (?,?,?,?,?,?,?)").run(newId(), patientId, "routine", "Breakfast at the kitchen table", "08:00", NOW, NOW);
  const prn = addMed(db, patientId, { name: "Oxycodone 5 mg tablet", prn: 1, prn_min_interval_hours: 6, prn_max_doses_per_day: 3 });
  addSchedule(db, patientId, prn, { time_of_day: "09:00" });
  const old = addMed(db, patientId, { name: "Warfarin 5 mg", discontinued_date: "2025-01-01", discontinued_reason: "Stopped by cardiologist" });
  addSchedule(db, patientId, old, { time_of_day: "17:00" });
  const undocumented = addMed(db, patientId, { name: "Vitamin D3" });
  addSchedule(db, patientId, undocumented, { time_of_day: "12:00", documented: 0 });

  const r = await tool("get_medication_schedule", { start_date: DAY, end_date: DAY });
  assert.equal(r.ok, true);
  const doses = r.data.doses.map((d) => `${d.time} ${d.medication_name}`);
  assert.deepEqual(doses, ["07:30 Glipizide 5 mg tablet", "08:00 Metformin 500 mg tablet", "18:00 Metformin 500 mg tablet"]);
  assert.equal(r.data.doses[0].time_basis, "documented_meal_time");

  const active = await tool("get_active_medications", {});
  assert.deepEqual(active.data.prn_medications.map((m) => m.name), ["Oxycodone 5 mg tablet"]);
  assert.ok(!active.data.medications.some((m) => m.name.startsWith("Warfarin")), "discontinued medication is not active");
  const disc = await tool("list_discontinued_medications", {});
  assert.deepEqual(disc.data.medications.map((m) => m.name), ["Warfarin 5 mg"]);
  assert.equal(disc.data.medications[0].ended_because, "discontinued");
});

test("instructions carry citations to the original prescription document and page", async () => {
  const { db, patientId, tool } = await setup();
  const med = addMed(db, patientId);
  const docId = newId();
  db.prepare(
    "INSERT INTO documents(id, patient_id, original_filename, media_type, size_bytes, sha256, storage_path, category, title, status, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(docId, patientId, "pharmacy_label.pdf", "application/pdf", 10, "x", "x", "pharmacy_label", "Metformin pharmacy label", "processed", NOW);
  db.prepare("INSERT INTO document_pages(id, document_id, patient_id, page_number, text, text_source) VALUES (?,?,?,?,?,?)").run(
    newId(),
    docId,
    patientId,
    1,
    "Metformin 500 mg tablet. Take 1 tablet by mouth twice daily with breakfast and supper. Qty 60.",
    "pdf_text",
  );
  const c = createCitation(db, { patientId, documentId: docId, pageNumber: 1, quote: "Take 1 tablet by mouth twice daily with breakfast and supper" });
  linkFact(db, "medications", med, c.id);
  const r = await tool("get_medication_instructions", { medication_id: med });
  assert.equal(r.ok, true);
  assert.equal(r.data.medication.sig, "Take 1 tablet by mouth twice daily with breakfast and supper.");
  assert.equal(r.data.medication.citations[0].verified, true);
  assert.equal(r.data.prescription_documents[0].document_id, docId);
  assert.equal(r.data.prescription_documents[0].url, `/documents/${docId}?page=1`);
});

test("reminder_given leaves the task open without implying intake; administered needs the administer role", async () => {
  const { db, patientId, caregiverId, tool } = await setup();
  const med = addMed(db, patientId);
  addSchedule(db, patientId, med, { time_of_day: "08:00" });
  addSchedule(db, patientId, med, { time_of_day: "18:00" });
  const task = addTask(db, patientId, med, `${DAY}T08:00`);

  const r = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T08:00`, status: "reminder_given" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.data.intake_confirmed, false);
  assert.match(r.data.message, /does not confirm the dose was taken/);
  const t = db.prepare("SELECT status, status_reason, completed_by FROM tasks WHERE id = ?").get(task);
  assert.equal(t.status, "scheduled");
  assert.match(t.status_reason, /intake not confirmed/);
  assert.equal(t.completed_by, null);
  assert.equal(computeQuantity(db, getMedicationRow(db, patientId, med)).quantity, 60, "a reminder does not reduce the supply");

  const denied = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T18:00`, status: "administered" });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "forbidden");
  const ui = await tool("get_active_medications", {});
  assert.ok(!ui.data.allowed_statuses.includes("administered"), "UI is not offered 'administered'");

  db.prepare("UPDATE caregiver_patients SET medication_role = 'administer' WHERE caregiver_id = ? AND patient_id = ?").run(caregiverId, patientId);
  const ok = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T18:00`, status: "administered" });
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  assert.equal(computeQuantity(db, getMedicationRow(db, patientId, med)).quantity, 59);
});

test("a dose can be recorded once; client_op_id makes retries idempotent; missed/refused update the task", async () => {
  const { db, patientId, caregiverId, tool } = await setup();
  const med = addMed(db, patientId);
  addSchedule(db, patientId, med, { time_of_day: "08:00" });
  addSchedule(db, patientId, med, { time_of_day: "18:00" });
  const morning = addTask(db, patientId, med, `${DAY}T08:00`);
  const evening = addTask(db, patientId, med, `${DAY}T18:00`);

  const first = recordMedicationStatus({ db, patientId, caregiverId, medicationId: med, scheduledFor: `${DAY}T08:00`, status: "taken", clientOpId: "op-1" });
  const replay = recordMedicationStatus({ db, patientId, caregiverId, medicationId: med, scheduledFor: `${DAY}T08:00`, status: "taken", clientOpId: "op-1" });
  assert.equal(replay.replayed, true);
  assert.equal(replay.event.id, first.event.id);
  const dup = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T08:00`, status: "taken" });
  assert.equal(dup.ok, false);
  assert.equal(dup.error.code, "conflict");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM medication_events WHERE medication_id = ?").get(med).n, 1);
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id = ?").get(morning).status, "completed");

  const missed = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T18:00`, status: "missed", note: "asleep" });
  assert.equal(missed.ok, true);
  assert.match(missed.data.message, /does not advise/);
  const t = db.prepare("SELECT status, status_reason FROM tasks WHERE id = ?").get(evening);
  assert.equal(t.status, "missed");
  assert.match(t.status_reason, /missed/i);

  const notScheduled = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T11:00`, status: "taken" });
  assert.equal(notScheduled.ok, false);
  assert.equal(notScheduled.error.code, "bad_request");
});

test("recording is blocked for conflicting or unverified medication records, and agents need an explicit caregiver instruction", async () => {
  const { db, patientId, tool } = await setup();
  const med = addMed(db, patientId, { record_status: "conflict" });
  addSchedule(db, patientId, med, { time_of_day: "08:00" });
  const r = await tool("record_medication_status", { medication_id: med, scheduled_for: `${DAY}T08:00`, status: "taken" });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "conflict");

  const ok = addMed(db, patientId, { name: "Lisinopril 10 mg" });
  addSchedule(db, patientId, ok, { time_of_day: "08:00" });
  const noStatement = await tool("record_medication_status", { medication_id: ok, scheduled_for: `${DAY}T08:00`, status: "taken" }, { actor: "agent:medication" });
  assert.equal(noStatement.ok, false);
  assert.match(noStatement.error.message, /explicit instruction/);
  const therapist = await tool("record_medication_status", { medication_id: ok, scheduled_for: `${DAY}T08:00`, status: "taken", caregiver_statement: "x" }, { actor: "agent:therapy" });
  assert.equal(therapist.error.code, "tool_not_permitted");
  const withStatement = await tool(
    "record_medication_status",
    { medication_id: ok, scheduled_for: `${DAY}T08:00`, status: "taken", caregiver_statement: "Mark the 8am lisinopril as taken" },
    { actor: "agent:assistant" },
  );
  assert.equal(withStatement.ok, true, JSON.stringify(withStatement.error));
  assert.match(withStatement.data.event.note, /caregiver instruction/);
  assert.equal(withStatement.data.event.actor, "agent:assistant");
});

test("quantity: dispensed minus recorded doses, inventory counts override, unknown stays unknown; refill math", () => {
  return setup().then(({ db, patientId, caregiverId }) => {
    const med = addMed(db, patientId, { quantity_dispensed: 60, units_per_dose: 1, refills_remaining: 0, last_fill_date: "2025-03-01", days_supply: 30 });
    addSchedule(db, patientId, med, { time_of_day: "08:00" });
    addSchedule(db, patientId, med, { time_of_day: "18:00" });
    recordMedicationStatus({ db, patientId, caregiverId, medicationId: med, scheduledFor: `${DAY}T08:00`, status: "taken" });
    recordMedicationStatus({ db, patientId, caregiverId, medicationId: med, scheduledFor: `${DAY}T18:00`, status: "taken" });
    let q = computeQuantity(db, getMedicationRow(db, patientId, med));
    assert.equal(q.status, "known");
    assert.equal(q.quantity, 58);
    assert.equal(db.prepare("SELECT quantity_on_hand FROM medications WHERE id = ?").get(med).quantity_on_hand, 58);

    const refill = refillPrediction(db, getMedicationRow(db, patientId, med), { today: "2025-03-11" });
    assert.equal(refill.usage.units_per_day, 2);
    assert.equal(refill.days_remaining, 29);
    assert.equal(refill.estimated_run_out_date, "2025-04-09");
    assert.equal(refill.reorder_by, "2025-04-02");
    assert.equal(refill.documented_next_fill_date, "2025-03-31");
    assert.equal(refill.needs_new_prescription, true);

    const counted = recordInventoryCount({ db, patientId, caregiverId, medicationId: med, count: 40 });
    assert.equal(counted.quantity.quantity, 40);
    assert.equal(counted.quantity.basis.kind, "inventory_count");
    recordMedicationStatus({ db, patientId, caregiverId, medicationId: med, scheduledFor: "2025-03-11T08:00", status: "taken" });
    // Force the clock tie on both sides of the inventory count.
    db.prepare("UPDATE medication_events SET recorded_at = ? WHERE medication_id = ?").run(counted.inventory_count.counted_at, med);
    q = computeQuantity(db, getMedicationRow(db, patientId, med));
    assert.equal(q.quantity, 39);

    const unknown = addMed(db, patientId, { name: "Vitamin D3", quantity_dispensed: null, units_per_dose: null });
    const u = computeQuantity(db, getMedicationRow(db, patientId, unknown));
    assert.equal(u.status, "unknown");
    assert.equal(u.quantity, null);
    const ru = refillPrediction(db, getMedicationRow(db, patientId, unknown), { today: "2025-03-11" });
    assert.equal(ru.status, "unknown");
    assert.equal(ru.days_remaining, null);
  });
});

test("PRN doses are checked against the documented minimum interval and daily maximum; warnings, never advice", async () => {
  const { db, patientId, caregiverId } = await setup();
  const med = addMed(db, patientId, { name: "Oxycodone 5 mg tablet", prn: 1, prn_min_interval_hours: 6, prn_max_doses_per_day: 3, quantity_dispensed: 20 });
  const now = "2025-03-10T23:00";
  const base = { db, patientId, caregiverId, medicationId: med, now };
  const a = await recordPrnDose({ ...base, takenAt: "2025-03-10T06:00" });
  assert.equal(a.recorded, true);
  assert.deepEqual(a.warnings, []);

  const tooSoon = await recordPrnDose({ ...base, takenAt: "2025-03-10T09:00" });
  assert.equal(tooSoon.recorded, false);
  assert.equal(tooSoon.requires_confirmation, true);
  assert.equal(tooSoon.warnings[0].code, "min_interval");
  assert.match(tooSoon.warnings[0].message, /documented minimum interval is 6 hours/);
  assert.doesNotMatch(JSON.stringify(tooSoon), /\bsafe\b/i);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM medication_events WHERE medication_id = ?").get(med).n, 1, "not recorded without confirmation");

  const confirmed = await recordPrnDose({ ...base, takenAt: "2025-03-10T09:00", confirmLimitExceeded: true });
  assert.equal(confirmed.recorded, true);
  assert.equal(confirmed.event.warnings[0].code, "min_interval");

  await recordPrnDose({ ...base, takenAt: "2025-03-10T15:30" });
  const fourth = await recordPrnDose({ ...base, takenAt: "2025-03-10T22:00" });
  assert.equal(fourth.recorded, false);
  assert.ok(fourth.warnings.some((w) => w.code === "max_per_day" && /maximum is 3 doses per day/.test(w.message)));
  assert.equal(fourth.prn_status.doses_today, 3);
  assert.match(fourth.prn_status.disclaimer, /does not advise/);

  const scheduledViaPrn = await recordPrnDose({ ...base, medicationId: addMed(db, patientId, { name: "Simvastatin" }), takenAt: "2025-03-10T20:00" }).catch((e) => e);
  assert.equal(scheduledViaPrn.code, "bad_request");
});

test("schedule tasks are matched to documented doses and recorded statuses show on the schedule", async () => {
  const { db, patientId, caregiverId } = await setup();
  const med = addMed(db, patientId);
  addSchedule(db, patientId, med, { time_of_day: "08:00" });
  const task = addTask(db, patientId, med, `${DAY}T08:15`); // scheduler placed it 15 minutes later
  const { occurrences } = medicationOccurrences(db, patientId, { startDate: DAY, endDate: DAY });
  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].task.id, task);
  assert.equal(occurrences[0].scheduled_for, `${DAY}T08:15`);
  recordMedicationStatus({ db, patientId, caregiverId, medicationId: med, scheduledFor: `${DAY}T08:15`, status: "refused", taskId: task });
  const after = medicationOccurrences(db, patientId, { startDate: DAY, endDate: DAY }).occurrences[0];
  assert.equal(after.event.status, "refused");
  assert.equal(after.recordable, false);
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id = ?").get(task).status, "skipped");
});
