// Reconciliation across documents: agreement adds citations; contradictions open discrepancies and
// mark records 'conflict'; NKA vs allergy; later explicit changes supersede; inferred changes do not.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { useTempDocumentsDir, uploadAndProcess } from "./doc-helpers.js";
import { setExtractorForTests } from "../../server/ingestion/index.js";

useTempDocumentsDir();
after(() => setExtractorForTests(null));

const src = (quote, page = 1) => ({ page, quote, section: null });

/** Upload plain-text documents whose extraction is given inline (filename -> { text, extraction }). */
async function ingest(t, docs) {
  const map = Object.fromEntries(docs.map((d) => [d.filename, d.extraction]));
  setExtractorForTests(({ document }) => map[document.original_filename] ?? null);
  return uploadAndProcess(
    t,
    t.patientId,
    docs.map((d) => ({ filename: d.filename, type: "text/plain", buffer: Buffer.from(d.text) })),
  );
}

const medDoc = (filename, date, strength, { text, extra = {} } = {}) => {
  const line = text ?? `Metformin ${strength} tablet: take 1 tablet by mouth twice daily with breakfast and dinner.`;
  return {
    filename,
    text: `Medication list ${date}\n${line}`,
    extraction: {
      document: { category: "medication_list", document_date: date },
      medications: [{ name: "Metformin", strength, dose: "1 tablet", frequency_text: "twice daily", times: [{ meal_anchor: "breakfast" }, { meal_anchor: "dinner" }], source: src(line) }],
      ...extra,
    },
  };
};

test("two documents that agree produce one record with two citations", async () => {
  const t = await setup();
  await ingest(t, [medDoc("a.txt", "2026-11-01", "500 mg"), medDoc("b.txt", "2026-11-10", "500 mg", { text: "Metformin 500 mg tablet twice daily (BID) with meals." })]);
  const meds = t.db.prepare("SELECT * FROM medications").all();
  assert.equal(meds.length, 1);
  assert.equal(meds[0].record_status, "active");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM fact_sources WHERE fact_table = 'medications' AND fact_id = ?").get(meds[0].id).n, 2);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies").get().n, 0);
});

test("a contradicting dose without change language opens a safety-critical discrepancy and marks both records 'conflict'", async () => {
  const t = await setup();
  await ingest(t, [medDoc("a.txt", "2026-11-01", "500 mg"), medDoc("b.txt", "2026-11-10", "1000 mg")]);
  const meds = t.db.prepare("SELECT strength, record_status FROM medications ORDER BY strength").all();
  assert.deepEqual(meds.map((m) => ({ ...m })), [
    { strength: "1000 mg", record_status: "conflict" },
    { strength: "500 mg", record_status: "conflict" },
  ]);
  const d = (await t.tool("get_open_discrepancies", {})).data.discrepancies;
  assert.equal(d.length, 1);
  assert.equal(d[0].severity, "safety_critical");
  assert.equal(d[0].entity_type, "medication");
  assert.equal(d[0].field, "strength");
  assert.equal(d[0].values.length, 2);
  assert.ok(d[0].values.every((v) => v.citation && v.citation.verified));
  const ch = t.db.prepare("SELECT basis, applied FROM record_changes").all();
  assert.deepEqual(ch.map((c) => ({ ...c })), [{ basis: "inferred", applied: 0 }]);
  // A conflicting record is never presented as a normal fact.
  const profile = (await t.tool("get_patient_profile", {})).data;
  assert.equal(profile.counts.open_discrepancies, 1);
});

test("a later document that explicitly states a change supersedes the old record (basis explicit)", async () => {
  const t = await setup();
  const changeLine = "Metformin increased to 1000 mg twice daily with breakfast and dinner.";
  await ingest(t, [
    medDoc("old.txt", "2026-11-01", "500 mg"),
    medDoc("new.txt", "2026-11-20", "1000 mg", {
      text: changeLine,
      extra: { explicit_changes: [{ entity_type: "medication", entity_name: "Metformin", change_type: "changed", field: "strength", old_value: "500 mg", new_value: "1000 mg", effective_date: "2026-11-20", source: src(changeLine) }] },
    }),
  ]);
  const meds = t.db.prepare("SELECT strength, record_status FROM medications ORDER BY record_status").all();
  assert.deepEqual(meds.map((m) => ({ ...m })), [
    { strength: "1000 mg", record_status: "active" },
    { strength: "500 mg", record_status: "superseded" },
  ]);
  const ch = t.db.prepare("SELECT change_type, basis, applied, field_changes_json FROM record_changes").get();
  assert.equal(ch.basis, "explicit");
  assert.equal(ch.applied, 1);
  assert.equal(ch.change_type, "updated");
  assert.match(ch.field_changes_json, /increased to 1000 mg/);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies").get().n, 0);
  const newMed = t.db.prepare("SELECT id FROM medications WHERE record_status = 'active'").get();
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM medication_schedules WHERE medication_id = ?").get(newMed.id).n, 2);
  const log = JSON.parse(t.db.prepare("SELECT processing_log_json FROM documents WHERE original_filename = 'new.txt'").get().processing_log_json);
  assert.equal(log.find((l) => l.step === "reconciled").summary.schedule_regeneration, true);
});

test("an explicit stop discontinues the medication; an older list processed later does not revive it", async () => {
  const t = await setup();
  const stopLine = "Stop lisinopril. Discontinued 2026-11-20 due to low blood pressure.";
  const lisLine = "Lisinopril 10 mg tablet once daily.";
  await ingest(t, [
    {
      filename: "list.txt",
      text: `List 2026-11-01\n${lisLine}`,
      extraction: { document: { category: "medication_list", document_date: "2026-11-01" }, medications: [{ name: "Lisinopril", strength: "10 mg", frequency_text: "once daily", source: src(lisLine) }] },
    },
    {
      filename: "stop.txt",
      text: `Discharge 2026-11-20\n${stopLine}`,
      extraction: { document: { category: "discharge_summary", document_date: "2026-11-20" }, explicit_changes: [{ entity_type: "medication", entity_name: "Lisinopril", change_type: "stopped", effective_date: "2026-11-20", reason: "low blood pressure", source: src(stopLine) }] },
    },
  ]);
  let rows = t.db.prepare("SELECT record_status, discontinued_date FROM medications").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ record_status: "inactive", discontinued_date: "2026-11-20" }]);
  assert.equal(t.db.prepare("SELECT basis FROM record_changes WHERE change_type = 'discontinued' AND applied = 1").get().basis, "explicit");

  // An older document uploaded afterwards is history, not a revival or a conflict.
  await ingest(t, [
    {
      filename: "older.txt",
      text: `Old list 2026-10-01\n${lisLine}`,
      extraction: { document: { category: "medication_list", document_date: "2026-10-01" }, medications: [{ name: "Lisinopril", strength: "10 mg", frequency_text: "once daily", source: src(lisLine) }] },
    },
  ]);
  rows = t.db.prepare("SELECT record_status FROM medications ORDER BY record_status").all();
  assert.deepEqual(rows.map((r) => r.record_status), ["inactive", "superseded"]);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies").get().n, 0);
});

test("'no known allergies' contradicting a documented allergy is a safety-critical discrepancy (either order)", async () => {
  for (const order of ["allergy-first", "nka-first"]) {
    const t = await setup();
    const allergy = {
      filename: "intake.txt",
      text: "Intake 2026-11-16\nAllergies: Penicillin (hives).",
      extraction: { document: { category: "intake_form", document_date: "2026-11-16" }, allergies: [{ substance: "Penicillin", category: "medication", reaction: "hives", source: src("Allergies: Penicillin (hives).") }] },
    };
    const nka = {
      filename: "er.txt",
      text: "ER note 2026-11-18\nAllergies: NKA (no known allergies).",
      extraction: { document: { category: "progress_note", document_date: "2026-11-18" }, allergy_statements: [{ statement: "no_known_allergies", source: src("Allergies: NKA (no known allergies).") }] },
    };
    if (order === "allergy-first") {
      await ingest(t, [allergy]);
      await ingest(t, [nka]);
    } else {
      await ingest(t, [nka]);
      await ingest(t, [allergy]);
    }
    const d = t.db.prepare("SELECT * FROM discrepancies").all();
    assert.equal(d.length, 1, order);
    assert.equal(d[0].severity, "safety_critical");
    assert.equal(d[0].entity_key, "allergy_status");
    assert.equal(t.db.prepare("SELECT record_status FROM allergies").get().record_status, "conflict");
    assert.equal(t.db.prepare("SELECT record_status FROM allergy_statements").get().record_status, "conflict");
    assert.equal(JSON.parse(d[0].values_json).length, 2);
  }
});

test("allergy reaction, diet limit, exercise reps and appointment time contradictions are flagged", async () => {
  const t = await setup();
  await ingest(t, [
    {
      filename: "one.txt",
      text: "Plan 2026-11-10\nPeanuts: hives.\nSodium no more than 2000 mg per day.\nHeel slides 2 sets of 10.\nOrtho visit 2026-12-21 at 10:15.",
      extraction: {
        document: { category: "plan_of_care", document_date: "2026-11-10" },
        allergies: [{ substance: "Peanuts", category: "food", reaction: "hives", source: src("Peanuts: hives.") }],
        dietary_restrictions: [{ kind: "sodium", description: "Sodium no more than 2000 mg per day", limit_value: 2000, limit_unit: "mg", limit_period: "day", source: src("Sodium no more than 2000 mg per day.") }],
        exercises: [{ name: "Heel slides", sets: 2, reps: 10, source: src("Heel slides 2 sets of 10.") }],
        appointments: [{ title: "Orthopedic follow-up", date: "2026-12-21", time: "10:15", provider_name: "Marcus Feldhaus, MD", source: src("Ortho visit 2026-12-21 at 10:15.") }],
      },
    },
    {
      filename: "two.txt",
      text: "Plan 2026-11-12\nPeanuts: anaphylaxis.\nSodium limit 1500 mg per day.\nHeel slides 2 sets of 15.\nOrtho visit 2026-12-22 at 10:15.",
      extraction: {
        document: { category: "plan_of_care", document_date: "2026-11-12" },
        allergies: [{ substance: "peanuts", category: "food", reaction: "anaphylaxis", source: src("Peanuts: anaphylaxis.") }],
        dietary_restrictions: [{ kind: "sodium", description: "Sodium limit 1500 mg per day", limit_value: 1500, limit_unit: "mg", limit_period: "day", source: src("Sodium limit 1500 mg per day.") }],
        exercises: [{ name: "Heel Slides", sets: 2, reps: 15, source: src("Heel slides 2 sets of 15.") }],
        appointments: [{ title: "Orthopedic follow-up", date: "2026-12-22", time: "10:15", provider_name: "Marcus Feldhaus, MD", source: src("Ortho visit 2026-12-22 at 10:15.") }],
      },
    },
  ]);
  const d = t.db.prepare("SELECT entity_type, field, severity FROM discrepancies ORDER BY entity_type").all().map((r) => ({ ...r }));
  assert.deepEqual(d, [
    { entity_type: "allergy", field: "reaction", severity: "safety_critical" },
    { entity_type: "appointment", field: "starts_at", severity: "important" },
    { entity_type: "dietary_restriction", field: "limit_value", severity: "safety_critical" },
    { entity_type: "exercise", field: "reps", severity: "safety_critical" },
  ]);
  for (const table of ["allergies", "dietary_restrictions", "pt_exercises", "appointments"]) {
    assert.deepEqual(t.db.prepare(`SELECT DISTINCT record_status FROM ${table}`).all().map((r) => r.record_status), ["conflict"], table);
  }
});

test("recurring care requirements, monitoring and caregiver availability come only from documented items", async () => {
  const t = await setup();
  const text = "Assignment 2026-11-25\nShower on shower chair 08:45 Tue, Fri (35 min).\nCheck blood glucose at 07:15 and 17:45; call if below 70.\nLaundry Monday and Thursday.\nOn duty 07:00-21:00 Monday through Friday. Daily break 14:30-16:30.\nBreakfast prepare 08:00.";
  await ingest(t, [
    {
      filename: "assign.txt",
      text,
      extraction: {
        document: { category: "assignment_sheet", document_date: "2026-11-25" },
        care_tasks: [
          { category: "personal_care", title: "Shower on shower chair", days_of_week: [2, 5], time_of_day: "08:45", duration_minutes: 35, source: src("Shower on shower chair 08:45 Tue, Fri (35 min).") },
          { category: "household", title: "Laundry", frequency: "weekly", days_of_week: [1, 4], source: src("Laundry Monday and Thursday.") },
          { category: "household", title: "Breakfast prepare", time_of_day: "08:00", source: src("Breakfast prepare 08:00.") },
        ],
        monitoring: [{ title: "Blood glucose check", measure: "blood glucose", times: ["07:15", "17:45"], frequency: "daily", report_thresholds: "call if below 70", source: src("Check blood glucose at 07:15 and 17:45; call if below 70.") }],
        caregiver_schedule: [
          { kind: "duty", days_of_week: [1, 2, 3, 4, 5], start_time: "07:00", end_time: "21:00", source: src("On duty 07:00-21:00 Monday through Friday.") },
          { kind: "break", days_of_week: null, start_time: "14:30", end_time: "16:30", source: src("Daily break 14:30-16:30.") },
        ],
      },
    },
  ]);
  const reqs = t.db.prepare("SELECT category, title, constraint_type, fixed_time, preferred_window_json, recurrence_json, duration_minutes, duration_source, origin FROM care_requirements WHERE origin = 'document' ORDER BY category, title, fixed_time").all().map((r) => ({ ...r }));
  assert.equal(reqs.length, 4, "meal preparation is excluded; glucose is one requirement per documented time");
  const [laundry, g1, g2, shower] = reqs;
  assert.deepEqual([laundry.title, laundry.constraint_type, JSON.parse(laundry.recurrence_json)], ["Laundry", "flexible", { freq: "weekly", days: [1, 4] }]);
  assert.deepEqual([g1.constraint_type, g1.fixed_time, g2.fixed_time], ["hard", "07:15", "17:45"]);
  assert.deepEqual([shower.constraint_type, JSON.parse(shower.preferred_window_json), shower.duration_minutes, shower.duration_source], ["soft", { start: "08:45", end: "08:45" }, 35, "documented"]);
  for (const r of t.db.prepare("SELECT id FROM care_requirements WHERE origin = 'document'").all()) {
    assert.ok(t.db.prepare("SELECT COUNT(*) n FROM fact_sources WHERE fact_table = 'care_requirements' AND fact_id = ?").get(r.id).n >= 1);
  }
  const avail = t.db.prepare("SELECT kind, COUNT(*) n, MIN(start_time) s, MAX(end_time) e, MIN(source) src FROM caregiver_availability WHERE caregiver_id = ? GROUP BY kind ORDER BY kind").all(t.caregiverId).map((r) => ({ ...r }));
  assert.deepEqual(avail, [
    { kind: "break", n: 7, s: "14:30", e: "16:30", src: "service_agreement" },
    { kind: "duty", n: 5, s: "07:00", e: "21:00", src: "service_agreement" },
  ]);
});

test("demographics fill only empty fields; a conflicting date of birth becomes a discrepancy", async () => {
  const t = await setup();
  const one = { filename: "id1.txt", text: "Client: Maya R. Ellison DOB 03/14/1948", extraction: { document: { category: "intake_form", document_date: "2026-11-16" }, demographics: [{ field: "full_name", value: "Maya R. Ellison", source: src("Client: Maya R. Ellison") }, { field: "dob", value: "1948-03-14", source: src("DOB 03/14/1948") }] } };
  const two = { filename: "id2.txt", text: "Patient Maya Ellison, born 03/15/1948", extraction: { document: { category: "progress_note", document_date: "2026-11-18" }, demographics: [{ field: "dob", value: "1948-03-15", source: src("born 03/15/1948") }] } };
  await ingest(t, [one, two]);
  const p = t.db.prepare("SELECT display_name, first_name, last_name, dob FROM patients WHERE id = ?").get(t.patientId);
  assert.deepEqual({ ...p }, { display_name: "Patient 1", first_name: "Maya", last_name: "Ellison", dob: "1948-03-14" });
  const d = t.db.prepare("SELECT entity_type, field, severity FROM discrepancies").all().map((r) => ({ ...r }));
  assert.deepEqual(d, [{ entity_type: "demographics", field: "dob", severity: "important" }]);
});

test("the same drug under different names is one record; units per dose come from the stated dose", async () => {
  const t = await setup();
  const line = (s) => ({ page: 1, quote: s, section: null });
  const a = ["Sennosides 8.6 mg / docusate sodium 50 mg tablet, 2 tablets at bedtime", "Vitamin D3 (cholecalciferol) 25 mcg (1,000 units) tablet, 1 tablet daily", "Epinephrine 0.3 mg auto-injector, inject into the outer thigh", "Glipizide 5 mg tablet: half of a 5 mg tablet before breakfast"];
  const b = ["Senna-S 8.6/50 mg 2 tablets at bedtime", "Vitamin D 1,000 units daily", "EpiPen 0.3 mg intramuscular", "Glipizide 2.5 mg (1/2 tablet) before breakfast"];
  await ingest(t, [
    {
      filename: "list1.txt",
      text: `List 2026-11-10\n${a.join("\n")}`,
      extraction: {
        document: { category: "medication_list", document_date: "2026-11-10" },
        medications: [
          { name: "Sennosides 8.6 mg / docusate sodium 50 mg tablet", strength: "8.6 mg sennosides / 50 mg docusate sodium", dose: "2 tablets", source: line(a[0]) },
          { name: "Vitamin D3 (cholecalciferol) 25 mcg (1,000 units) tablet", strength: "25 mcg (1,000 units)", dose: "1 tablet", source: line(a[1]) },
          { name: "Epinephrine 0.3 mg auto-injector", strength: "0.3 mg", route: "into the outer thigh", source: line(a[2]) },
          { name: "Glipizide 5 mg tablet", strength: "5 mg", dose: "half of a 5 mg tablet", source: line(a[3]) },
        ],
      },
    },
    {
      filename: "list2.txt",
      text: `List 2026-11-20\n${b.join("\n")}`,
      extraction: {
        document: { category: "medication_list", document_date: "2026-11-20" },
        medications: [
          { name: "Senna-S", strength: "8.6/50 mg", dose: "2 tablets", source: line(b[0]) },
          { name: "Vitamin D", strength: "1,000 units", source: line(b[1]) },
          { name: "EpiPen", strength: "0.3 mg", route: "intramuscular", source: line(b[2]) },
          { name: "Glipizide", dose: "2.5 mg (1/2 tablet)", source: line(b[3]) },
        ],
      },
    },
  ]);
  const meds = t.db.prepare("SELECT name, record_status, units_per_dose, quantity_unit FROM medications ORDER BY name").all().map((r) => ({ ...r }));
  assert.equal(meds.length, 4, JSON.stringify(meds));
  assert.ok(meds.every((m) => m.record_status === "active"));
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies").get().n, 0);
  const gl = meds.find((m) => m.name.startsWith("Glipizide"));
  assert.deepEqual([gl.units_per_dose, gl.quantity_unit], [0.5, "tablet"]);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM fact_sources WHERE fact_table = 'medications'").get().n, 8);
});

test("items with the same fixture fact id merge across documents even when named differently", async () => {
  const t = await setup();
  const ex = (date, name, task, file) => ({
    filename: file,
    text: `HEP ${date}\n${name}: 1 set of 10, hold 10 seconds, 2 times a day.\n${task} daily.`,
    extraction: {
      document: { category: "physical_therapy_plan", document_date: date },
      exercises: [{ _key: "pt.seated_knee_flexion", name, sets: 1, reps: 10, hold_seconds: 10, times_per_day: 2, source: src(`${name}: 1 set of 10, hold 10 seconds, 2 times a day.`) }],
      care_tasks: [{ _key: "care.bowel_tracking", category: "monitoring", title: task, frequency: "daily", source: src(`${task} daily.`) }],
    },
  });
  await ingest(t, [ex("2026-11-23", "Seated knee bends", "Bowel tracking", "a.txt"), ex("2026-11-25", "Seated knee flexion", "Bowel movement record", "b.txt")]);
  const rows = t.db.prepare("SELECT id, name, record_status FROM pt_exercises").all();
  assert.equal(rows.length, 1);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM fact_sources WHERE fact_table = 'pt_exercises' AND fact_id = ?").get(rows[0].id).n, 2);
  const reqs = t.db.prepare("SELECT id FROM care_requirements WHERE origin = 'document'").all();
  assert.equal(reqs.length, 1);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM fact_sources WHERE fact_table = 'care_requirements' AND fact_id = ?").get(reqs[0].id).n, 2);
});
