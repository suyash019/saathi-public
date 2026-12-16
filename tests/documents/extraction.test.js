// Extraction into structured records: medications, allergies, PT, citations (verified or not),
// missing values stay null, scanned documents via fixture transcription, fixture replay mapping.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { useTempDocumentsDir, makePdf, uploadAndProcess, sha256, TINY_PNG } from "./doc-helpers.js";
import { setExtractorForTests } from "../../server/ingestion/index.js";
import { registerFixtureManifest, clearRegisteredManifests, manifestToExtraction } from "../../server/ingestion/fixture-replay.js";
import { parseDays, parseTime } from "../../server/ingestion/fixture-map.js";

useTempDocumentsDir();
after(() => {
  setExtractorForTests(null);
  clearRegisteredManifests();
});

const MED_TEXT = [
  "Medication List - 2026-11-20",
  "Metformin 500 mg tablet: take 1 tablet by mouth twice daily with breakfast and dinner.",
  "Lisinopril 10 mg tablet: take 1 tablet once daily at 08:00.",
  "Allergies: Penicillin - hives. Peanuts - anaphylaxis.",
];
const PT_TEXT = ["Home Exercise Program - 2026-11-21", "Heel slides: 2 sets of 10, hold 5 seconds, 2 times a day.", "Precaution: no pivoting on the right leg."];

const src = (page, quote) => ({ page, quote, section: null });

function extractorFor(map) {
  return ({ document }) => map[document.original_filename] ?? null;
}

test("medications, allergies and exercises are extracted with verified citations; missing values stay null", async () => {
  const t = await setup();
  setExtractorForTests(
    extractorFor({
      "meds.pdf": {
        document: { category: "medication_list", title: "Medication List", document_date: "2026-11-20", author: "Pleasant Ridge Primary Care", summary: "Current medications and allergies." },
        medications: [
          { name: "Metformin", strength: "500 mg", dose: "1 tablet", route: "by mouth", frequency_text: "twice daily", sig: "take 1 tablet by mouth twice daily with breakfast and dinner", times: [{ meal_anchor: "breakfast" }, { meal_anchor: "dinner" }], source: src(1, "Metformin 500 mg tablet: take 1 tablet by mouth twice daily with breakfast and dinner.") },
          { name: "Lisinopril", strength: "10 mg", dose: "1 tablet", frequency_text: "once daily", times: [{ time_of_day: "08:00" }], source: src(1, "Lisinopril 10 mg tablet: take 1 tablet once daily at 08:00.") },
        ],
        allergies: [
          { substance: "Penicillin", category: "medication", reaction: "hives", source: src(1, "Penicillin - hives") },
          { substance: "Peanuts", category: "food", reaction: "anaphylaxis", severity: "severe", source: src(1, "Peanuts - anaphylaxis") },
        ],
      },
      "pt.pdf": {
        document: { category: "physical_therapy_plan", title: "Home Exercise Program", document_date: "2026-11-21" },
        pt_plan: { therapist: "Rachel Nwosu, PT", precautions: ["No pivoting on the right leg"], goals: [], source: src(1, "Precaution: no pivoting on the right leg.") },
        exercises: [{ name: "Heel slides", sets: 2, reps: 10, hold_seconds: 5, times_per_day: 2, source: src(1, "Heel slides: 2 sets of 10, hold 5 seconds, 2 times a day.") }],
      },
    }),
  );
  await uploadAndProcess(t, t.patientId, [
    { filename: "meds.pdf", type: "application/pdf", buffer: makePdf([MED_TEXT]) },
    { filename: "pt.pdf", type: "application/pdf", buffer: makePdf([PT_TEXT]) },
  ]);

  const meds = await t.tool("get_patient_profile", {});
  assert.equal(meds.data.counts.active_medications, 2);
  const metformin = t.db.prepare("SELECT * FROM medications WHERE name = 'Metformin'").get();
  assert.equal(metformin.record_status, "active");
  assert.equal(metformin.strength, "500 mg");
  assert.equal(metformin.units_per_dose, 1);
  assert.equal(metformin.prescriber_name, null, "missing information stays null");
  assert.equal(metformin.max_daily_dose, null);
  const sched = t.db.prepare("SELECT time_of_day, meal_anchor, documented FROM medication_schedules WHERE medication_id = ? ORDER BY meal_anchor").all(metformin.id);
  assert.deepEqual(sched.map((s) => ({ ...s })), [
    { time_of_day: null, meal_anchor: "breakfast", documented: 1 },
    { time_of_day: null, meal_anchor: "dinner", documented: 1 },
  ]);
  const lis = t.db.prepare("SELECT * FROM medications WHERE name = 'Lisinopril'").get();
  assert.deepEqual(t.db.prepare("SELECT time_of_day FROM medication_schedules WHERE medication_id = ?").all(lis.id).map((r) => r.time_of_day), ["08:00"]);

  const allergies = (await t.tool("get_patient_allergies", {})).data.allergies;
  assert.equal(allergies.length, 2);
  for (const a of allergies) {
    assert.equal(a.record_status, "active");
    assert.equal(a.citations.length, 1);
    assert.equal(a.citations[0].verified, true);
    assert.equal(a.citations[0].page, 1);
    assert.match(a.citations[0].url, /^\/documents\/.+\?page=1$/);
  }
  const ex = t.db.prepare("SELECT * FROM pt_exercises").get();
  assert.deepEqual([ex.sets, ex.reps, ex.hold_seconds, ex.times_per_day, ex.days_per_week], [2, 10, 5, 2, null]);
  assert.ok(ex.plan_id);
  const plan = t.db.prepare("SELECT * FROM pt_plans").get();
  assert.deepEqual(JSON.parse(plan.precautions_json), ["No pivoting on the right leg"]);

  // Document metadata from extraction.
  const doc = t.db.prepare("SELECT * FROM documents WHERE original_filename = 'meds.pdf'").get();
  assert.equal(doc.category, "medication_list");
  assert.equal(doc.document_date, "2026-11-20");
  assert.equal(doc.extraction_provider, "injected");
  assert.equal(doc.summary, "Current medications and allergies.");

  // The viewer's fact list links each fact to its page.
  const detail = (await t.request("GET", `/api/documents/${doc.id}`)).json();
  assert.ok(detail.facts.some((f) => f.type === "medications" && f.page === 1 && f.verified));
});

test("a quote that is not on the page leaves the citation unverified and the safety-critical fact needs_review", async () => {
  const t = await setup();
  setExtractorForTests(() => ({
    document: { category: "medication_list", document_date: "2026-11-20" },
    medications: [
      { name: "Glipizide", strength: "5 mg", source: src(1, "Glipizide 5 mg tablet once daily before breakfast") }, // not in the text
      { name: "Metformin", strength: "500 mg", source: src(2, "Metformin 500 mg tablet") }, // on page 1, not page 2
    ],
  }));
  await uploadAndProcess(t, t.patientId, [{ filename: "list.pdf", type: "application/pdf", buffer: makePdf([MED_TEXT, ["Page two: nothing about medications here."]]) }]);
  const gl = t.db.prepare("SELECT * FROM medications WHERE name = 'Glipizide'").get();
  assert.equal(gl.record_status, "needs_review");
  const c = t.db.prepare("SELECT c.* FROM source_citations c JOIN fact_sources fs ON fs.citation_id = c.id WHERE fs.fact_table = 'medications' AND fs.fact_id = ?").get(gl.id);
  assert.equal(c.verified, 0);
  // Quote on a different page than stated: relocated and verified.
  const mf = t.db.prepare("SELECT * FROM medications WHERE name = 'Metformin'").get();
  assert.equal(mf.record_status, "active");
  const c2 = t.db.prepare("SELECT c.* FROM source_citations c JOIN fact_sources fs ON fs.citation_id = c.id WHERE fs.fact_table = 'medications' AND fs.fact_id = ?").get(mf.id);
  assert.equal(c2.verified, 1);
  assert.equal(c2.page_number, 1);
  const warn = t.db.prepare("SELECT kind FROM document_warnings WHERE kind = 'quote_unverified'").all();
  assert.equal(warn.length, 1);
});

test("a scanned PDF gets its text from the fixture transcription (no model) and facts verify against it", async () => {
  const t = await setup();
  setExtractorForTests(null);
  const pdf = makePdf([[], []]); // two image-only pages
  const transcription = ["UPCOMING APPOINTMENTS\nFasting blood test on Thursday, December 3, 2026 at 7:30 AM.", "Follow-up visit Tuesday, December 8, 2026 at 1:30 PM with Grace Lindqvist, MD."];
  registerFixtureManifest(sha256(pdf), {
    document_id: "test_scanned",
    filename: "appointments_scanned.pdf",
    title: "Upcoming appointments",
    category: "appointment_notice",
    document_date: "2026-11-19",
    author: "Pleasant Ridge Primary Care (Synthetic)",
    media_type: "application/pdf",
    scanned: true,
    pages: 2,
    facts: [
      { fact_id: "appt.fasting_labs", entity: "appointment", page: 1, quote: "Fasting blood test on Thursday, December 3, 2026 at 7:30 AM.", fields: { date: "2026-12-03", time: "07:30", type: "Fasting blood test", fasting_required: true } },
      { fact_id: "appt.pcp_followup", entity: "appointment", page: 2, quote: "Follow-up visit Tuesday, December 8, 2026 at 1:30 PM with Grace Lindqvist, MD.", fields: { date: "2026-12-08", time: "13:30", provider: "Grace Lindqvist, MD", purpose: "Follow-up visit" } },
    ],
    page_text: transcription,
  });
  await uploadAndProcess(t, t.patientId, [{ filename: "appointments_scanned.pdf", type: "application/pdf", buffer: pdf }]);
  const doc = t.db.prepare("SELECT * FROM documents").get();
  assert.equal(doc.is_scanned, 1);
  assert.equal(doc.extraction_provider, "fixture-replay");
  assert.equal(doc.category, "appointment_notice");
  const pages = t.db.prepare("SELECT page_number, text_source, text FROM document_pages WHERE document_id = ? ORDER BY page_number").all(doc.id);
  assert.deepEqual(pages.map((p) => p.text_source), ["ocr_fixture", "ocr_fixture"]);
  assert.match(pages[0].text, /Fasting blood test/);
  const appts = t.db.prepare("SELECT title, starts_at, record_status, prep_instructions FROM appointments ORDER BY starts_at").all();
  assert.deepEqual(appts.map((a) => a.starts_at), ["2026-12-03T07:30", "2026-12-08T13:30"]);
  assert.ok(appts.every((a) => a.record_status === "active"));
  assert.match(appts[0].prep_instructions, /Fasting required/);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM source_citations WHERE verified = 1").get().n, 2);
});

test("an image without a model or fixture is stored with no text and no records", async () => {
  const t = await setup();
  setExtractorForTests(null);
  await uploadAndProcess(t, t.patientId, [{ filename: "label.png", type: "image/png", buffer: TINY_PNG }]);
  const d = t.db.prepare("SELECT * FROM documents").get();
  assert.equal(d.status, "processed");
  assert.equal(d.extraction_provider, "none");
  assert.equal(t.db.prepare("SELECT text_source FROM document_pages WHERE document_id = ?").get(d.id).text_source, "none");
  const log = JSON.parse(d.processing_log_json);
  assert.ok(log.some((l) => l.step === "ocr" && l.provider === "none" && /Text unavailable/.test(l.message)));
});

test("fixture manifests map canonical entities into the extraction schema", () => {
  const { data, unmapped } = manifestToExtraction({
    filename: "x.pdf",
    title: "Assignment sheet",
    category: "assignment_sheet",
    document_date: "2026-11-25",
    author: "Agency",
    facts: [
      { fact_id: "med.glipizide", entity: "medication", page: 3, quote: "Glipizide 5 mg tablet 2.5 mg (1/2 tablet) 07:30", fields: { name: "Glipizide 5 mg tablet", dose: "2.5 mg (1/2 tablet)", times: ["07:30"], prn: false, frequency: "once daily, 30 minutes before breakfast" } },
      { fact_id: "allergy.peanut", entity: "allergy", page: 1, quote: "Peanuts - anaphylaxis", fields: { allergen: "Peanuts", type: "food", severity: "Severe" } },
      { fact_id: "diet.consistent_carb", entity: "diet", page: 4, quote: "Carbohydrate: 45-60 grams at each meal and 15-20 grams at each of 2 snacks.", fields: { meal_carb_g_min: 45, meal_carb_g_max: 60, snack_carb_g_min: 15, snack_carb_g_max: 20 } },
      { fact_id: "diet.sodium_2000", entity: "diet", page: 4, quote: "Sodium: no more than 2,000 mg per day.", fields: { limit_mg_per_day: 2000 } },
      { fact_id: "pt.quad_sets", entity: "exercise", page: 2, quote: "Quad sets: 2 sets of 10, hold 5 seconds, 2 times a day.", fields: { name: "Quad sets", sets: 2, reps: 10, hold_seconds: 5, times_per_day: 2 } },
      { fact_id: "care.bathing", entity: "care_task", page: 2, quote: "Shower on shower chair (hands-on) 08:45 Tue, Fri", fields: { task: "Shower on shower chair (hands-on)", minutes_per_occurrence: 35, canonical_days: ["Tuesday", "Friday"], canonical_times: ["08:45"] } },
      { fact_id: "care.breakfast_prep", entity: "care_task", page: 2, quote: "Breakfast - prepare / serve 08:00", fields: { task: "Breakfast - prepare / serve", canonical_times: ["08:00"] } },
      { fact_id: "monitor.blood_glucose", entity: "monitoring", page: 1, quote: "Check blood glucose twice daily at 07:15 and 17:45", fields: { frequency: "Twice daily", times: ["07:15", "17:45"], target: "90-150 mg/dL" } },
      { fact_id: "caregiver.break", entity: "caregiver_schedule", page: 1, quote: "Daily break 14:30-16:30", fields: { start: "14:30", end: "16:30" } },
      { fact_id: "caregiver.days_off", entity: "caregiver_schedule", page: 1, quote: "Off from Saturday 07:00 to Monday 07:00", fields: { days: ["Saturday", "Sunday"], off_from: "Saturday 07:00", off_until: "Monday 07:00" } },
      { fact_id: "contact.leah_park", entity: "contact", page: 1, quote: "Leah M. Park (daughter) 919-555-0143", fields: { name: "Leah M. Park", relationship: "Daughter; health care agent", phone: "919-555-0143" } },
      { fact_id: "patient.code_status", entity: "patient", page: 1, quote: "Full Code", fields: { value: "Full Code" } },
      { fact_id: "x.unknown", entity: "mystery_entity", page: 1, quote: "?", fields: {} },
    ],
  });
  assert.equal(data.document.category, "assignment_sheet");
  assert.equal(data.medications[0].strength, "5 mg");
  assert.deepEqual(data.medications[0].times.map((x) => x.time_of_day), ["07:30"]);
  assert.equal(data.allergies[0].category, "food");
  assert.deepEqual(
    data.dietary_restrictions.map((d) => [d.kind, d.limit_min, d.limit_value, d.limit_unit, d.limit_period]),
    [
      ["carbohydrate", 45, 60, "g", "meal"],
      ["carbohydrate", 15, 20, "g", "snack"],
      ["sodium", null, 2000, "mg", "day"],
    ],
  );
  assert.equal(data.exercises[0].hold_seconds, 5);
  assert.equal(data.care_tasks.length, 1, "meal preparation is not a care requirement");
  assert.deepEqual([data.care_tasks[0].category, data.care_tasks[0].time_of_day, data.care_tasks[0].duration_minutes], ["personal_care", "08:45", 35]);
  assert.deepEqual(data.care_tasks[0].days_of_week, [2, 5]);
  assert.deepEqual(data.monitoring[0].times, ["07:15", "17:45"]);
  assert.deepEqual(
    data.caregiver_schedule.map((c) => [c.kind, c.days_of_week, c.start_time, c.end_time]),
    [
      ["break", null, "14:30", "16:30"],
      ["off", [6], "07:00", "23:59"],
      ["off", [0], "00:00", "23:59"],
      ["off", [1], "00:00", "07:00"],
    ],
  );
  assert.equal(data.emergency_contacts[0].is_healthcare_proxy, true);
  assert.equal(data.advance_directive.code_status, "Full Code");
  assert.deepEqual(unmapped, ["x.unknown (mystery_entity)"]);
  assert.deepEqual(parseDays("Mon-Fri"), [1, 2, 3, 4, 5]);
  assert.equal(parseTime("1:30 PM"), "13:30");
});
