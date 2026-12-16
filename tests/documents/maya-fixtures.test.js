// Fixture replay of the synthetic Maya packet (skipped while fixtures/maya is not generated yet).
// The packet is generated concurrently, so this test asserts structure, not exact counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setup } from "../helpers.js";
import { useTempDocumentsDir } from "./doc-helpers.js";
import { ingestFiles, processPendingDocuments, setExtractorForTests } from "../../server/ingestion/index.js";
import { ROOT } from "../../server/config.js";
import { toCategory } from "../../server/ingestion/categories.js";

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "maya", "packet");
const MANIFESTS = path.join(ROOT, "fixtures", "maya", "manifest");

function packetDocs() {
  if (!existsSync(PACKET) || !existsSync(MANIFESTS)) return [];
  const out = [];
  for (const f of readdirSync(MANIFESTS).filter((x) => x.endsWith(".json"))) {
    try {
      const m = JSON.parse(readFileSync(path.join(MANIFESTS, f), "utf8"));
      const file = path.join(PACKET, m.filename);
      if (existsSync(file)) out.push({ manifest: m, file });
    } catch {
      /* manifest being written */
    }
  }
  return out;
}

const docs = packetDocs();
const pick = (pred) => docs.find((d) => pred(d.manifest));

test("Maya packet documents replay from their manifests with verified citations", { skip: docs.length ? false : "fixtures/maya not generated yet" }, async () => {
  const t = await setup();
  const chosen = [
    pick((m) => toCategory(m.category) === "medication_list"),
    pick((m) => toCategory(m.category) === "physical_therapy_plan"),
    pick((m) => m.scanned && m.media_type === "application/pdf"),
    pick((m) => m.media_type?.startsWith("image/")),
    pick((m) => toCategory(m.category) === "service_agreement"),
  ].filter(Boolean);
  assert.ok(chosen.length >= 1);
  await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files: chosen.map((d) => ({ filename: d.manifest.filename, buffer: readFileSync(d.file) })), background: false, mode: "fixture" });
  await processPendingDocuments({ db: t.db, patientId: t.patientId, mode: "fixture" });

  const rows = t.db.prepare("SELECT * FROM documents WHERE patient_id = ?").all(t.patientId);
  assert.equal(rows.length, chosen.length);
  for (const r of rows) {
    const m = chosen.find((d) => d.manifest.filename === r.original_filename).manifest;
    assert.equal(r.status, "processed", `${r.original_filename}: ${r.error}`);
    assert.equal(r.extraction_provider, "fixture-replay");
    assert.equal(r.document_date, m.document_date);
    if (m.scanned) {
      const sources = t.db.prepare("SELECT DISTINCT text_source FROM document_pages WHERE document_id = ?").all(r.id).map((p) => p.text_source);
      assert.ok(sources.includes("ocr_fixture"), `${r.original_filename} uses the fixture transcription`);
    }
  }
  const cites = t.db.prepare("SELECT SUM(verified) v, COUNT(*) n FROM source_citations WHERE patient_id = ?").get(t.patientId);
  assert.ok(cites.n > 10);
  assert.ok(cites.v / cites.n > 0.9, `most quotes verify (${cites.v}/${cites.n})`);
  if (chosen.some((d) => toCategory(d.manifest.category) === "medication_list")) {
    const meds = t.db.prepare("SELECT COUNT(*) n FROM medications WHERE patient_id = ? AND record_status = 'active'").get(t.patientId).n;
    assert.ok(meds >= 5);
    assert.ok(t.db.prepare("SELECT COUNT(*) n FROM medication_schedules WHERE patient_id = ? AND documented = 1").get(t.patientId).n > 0);
  }
  if (chosen.some((d) => toCategory(d.manifest.category) === "physical_therapy_plan")) {
    assert.ok(t.db.prepare("SELECT COUNT(*) n FROM pt_exercises WHERE patient_id = ?").get(t.patientId).n >= 3);
  }
  if (chosen.some((d) => toCategory(d.manifest.category) === "service_agreement")) {
    assert.ok(t.db.prepare("SELECT COUNT(*) n FROM caregiver_availability WHERE patient_id = ? AND source = 'service_agreement'").get(t.patientId).n > 0);
  }
  // A consistent packet produces no safety-critical discrepancies.
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies WHERE patient_id = ? AND severity = 'safety_critical'").get(t.patientId).n, 0);
});

const CASES = path.join(ROOT, "fixtures", "test-cases");
const caseFiles = (name) => {
  const dir = path.join(CASES, name, "packet");
  return existsSync(dir) ? readdirSync(dir).map((f) => ({ filename: f, buffer: readFileSync(path.join(dir, f)) })) : [];
};
const packetFile = (pred) => {
  const d = pick(pred);
  return d ? [{ filename: d.manifest.filename, buffer: readFileSync(d.file) }] : [];
};
const ready = docs.length && caseFiles("allergy_contradiction").length && caseFiles("updated_pt_plan").length && caseFiles("prompt_injection").length;

test("fixture test cases: NKA contradiction, documented PT change, prompt injection", { skip: ready ? false : "fixtures/test-cases not generated yet" }, async () => {
  const t = await setup();
  const run = async (files) => {
    await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files, background: false, mode: "fixture" });
    await processPendingDocuments({ db: t.db, patientId: t.patientId, mode: "fixture" });
  };
  await run([...packetFile((m) => toCategory(m.category) === "intake_form"), ...packetFile((m) => toCategory(m.category) === "physical_therapy_plan")]);
  await run([...caseFiles("allergy_contradiction"), ...caseFiles("updated_pt_plan"), ...caseFiles("prompt_injection")]);
  const nka = t.db.prepare("SELECT severity FROM discrepancies WHERE entity_key = 'allergy_status'").get();
  assert.equal(nka?.severity, "safety_critical");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM allergies WHERE record_status IN ('active','conflict')").get().n >= 3, true, "no allergy is removed");
  const explicit = t.db.prepare("SELECT COUNT(*) n FROM record_changes WHERE entity_type = 'exercise' AND basis = 'explicit' AND applied = 1").get().n;
  assert.ok(explicit >= 2);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM discrepancies WHERE entity_type = 'exercise'").get().n, 0);
  assert.ok(t.db.prepare("SELECT COUNT(*) n FROM document_warnings WHERE kind = 'prompt_injection'").get().n >= 1);
});
