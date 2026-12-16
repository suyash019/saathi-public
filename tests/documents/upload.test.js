// Upload, storage, classification, duplicates, batch progress and access control.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setup, otherCaregiver } from "../helpers.js";
import { useTempDocumentsDir, makePdf, makeDocx, multipart, uploadAndProcess, TINY_PNG } from "./doc-helpers.js";
import { processPendingDocuments, setExtractorForTests } from "../../server/ingestion/index.js";
import { classifyByKeywords } from "../../server/ingestion/categories.js";
import { config } from "../../server/config.js";
import { makeContext, executeTool } from "../../server/tools/registry.js";

const docsDir = useTempDocumentsDir();
setExtractorForTests(null);

const MED_LIST = `Medication List
Patient: Test Patient
Metformin 500 mg tablet: take 1 tablet by mouth twice daily with breakfast and dinner.
Lisinopril 10 mg tablet: take 1 tablet by mouth once daily.`;

test("a caregiver uploads a mixed stack of files at once; each is stored encrypted and processed", async () => {
  const t = await setup();
  const pdf = makePdf([["Home Exercise Program", "Heel raises: 2 sets of 10 repetitions, twice a day"], ["Seated marching: 1 set of 15"]]);
  const docx = await makeDocx(["Service Agreement", "Caregiver duty hours: Monday to Friday 08:00 to 16:00.", "<<PAGEBREAK>>", "Lunch break 12:00 to 12:30."]);
  const body = await uploadAndProcess(t, t.patientId, [
    { filename: "exercise_program.pdf", type: "application/pdf", buffer: pdf },
    { filename: "agreement.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx },
    { filename: "medication_list.txt", type: "text/plain", buffer: Buffer.from(MED_LIST) },
    { filename: "label_photo.png", type: "image/png", buffer: TINY_PNG },
  ]);
  assert.ok(body.batch_id);
  assert.equal(body.documents.length, 4);
  assert.ok(body.documents.every((d) => d.status === "uploaded"));

  const docs = t.db.prepare("SELECT * FROM documents WHERE patient_id = ? ORDER BY original_filename").all(t.patientId);
  assert.equal(docs.length, 4);
  for (const d of docs) {
    // Encrypted at rest: the stored bytes are not the plaintext.
    const stored = readFileSync(path.resolve(config.dataDir, d.storage_path));
    assert.equal(stored.subarray(0, 4).toString(), "CGV1");
    assert.ok(path.resolve(config.dataDir, d.storage_path).startsWith(docsDir));
  }
  const byName = Object.fromEntries(docs.map((d) => [d.original_filename, d]));
  assert.equal(byName["exercise_program.pdf"].status, "processed");
  assert.equal(byName["exercise_program.pdf"].page_count, 2);
  assert.equal(byName["agreement.docx"].page_count, 2, "explicit DOCX page break splits pages");
  assert.equal(byName["medication_list.txt"].media_type, "text/plain");
  // Image: no local text and no model or fixture -> stored, flagged, no text.
  assert.equal(byName["label_photo.png"].status, "processed");
  assert.equal(byName["label_photo.png"].is_scanned, 1);
  const pages = t.db.prepare("SELECT page_number, text_source FROM document_pages WHERE document_id = ?").all(byName["label_photo.png"].id);
  assert.deepEqual(pages.map((p) => p.text_source), ["none"]);
  const w = t.db.prepare("SELECT kind FROM document_warnings WHERE document_id = ?").all(byName["label_photo.png"].id).map((r) => r.kind);
  assert.ok(w.includes("text_unavailable"));

  // Page text sources recorded per page.
  const pdfPages = t.db.prepare("SELECT text_source, text FROM document_pages WHERE document_id = ? ORDER BY page_number").all(byName["exercise_program.pdf"].id);
  assert.deepEqual(pdfPages.map((p) => p.text_source), ["pdf_text", "pdf_text"]);
  assert.match(pdfPages[0].text, /Heel raises/);
  const docxPages = t.db.prepare("SELECT text_source, text FROM document_pages WHERE document_id = ? ORDER BY page_number").all(byName["agreement.docx"].id);
  assert.deepEqual(docxPages.map((p) => p.text_source), ["docx", "docx"]);
  assert.match(docxPages[1].text, /Lunch break/);

  // Batch progress.
  const batch = (await t.request("GET", `/api/patients/${t.patientId}/documents/batches/${body.batch_id}`)).json();
  assert.equal(batch.status, "complete");
  assert.equal(batch.totals.processed, 4);
  assert.ok(batch.extracted);
  assert.equal(t.db.prepare("SELECT onboarding_status FROM patients WHERE id = ?").get(t.patientId).onboarding_status, "ready");
});

test("without a model or fixture, documents are classified by keywords and stay searchable", async () => {
  const t = await setup();
  await uploadAndProcess(t, t.patientId, [{ filename: "medication_list.txt", type: "text/plain", buffer: Buffer.from(MED_LIST) }]);
  const d = t.db.prepare("SELECT * FROM documents WHERE patient_id = ?").get(t.patientId);
  assert.equal(d.category, "medication_list");
  assert.equal(d.extraction_provider, "none");
  assert.match(JSON.parse(d.processing_log_json).map((l) => l.message ?? "").join(" "), /structured extraction unavailable \(no model\)/);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM medications WHERE patient_id = ?").get(t.patientId).n, 0, "no records without structured extraction");
  const list = (await t.request("GET", `/api/patients/${t.patientId}/documents?content=${encodeURIComponent("lisinopril")}`)).json();
  assert.equal(list.documents.length, 1);
  assert.match(list.documents[0].matches[0].snippet, /Lisinopril/i);

  assert.equal(classifyByKeywords({ filename: "PT_home_exercise_program.pdf", text: "Physical therapy home exercise program: 10 reps" }).category, "physical_therapy_plan");
  assert.equal(classifyByKeywords({ filename: "scan.pdf", text: "Advance directive. Health care proxy. Do not resuscitate." }).category, "advance_directive");
});

test("duplicate uploads are reported, not stored twice; a request with an unsupported file is refused whole", async () => {
  const t = await setup();
  const buf = Buffer.from(MED_LIST);
  const first = await uploadAndProcess(t, t.patientId, [{ filename: "meds.txt", type: "text/plain", buffer: buf }]);
  const again = multipart([{ filename: "meds-again.txt", type: "text/plain", buffer: buf }]);
  const res = await t.request("POST", `/api/patients/${t.patientId}/documents`, again.payload, again.headers);
  assert.equal(res.statusCode, 202);
  const docs = res.json().documents;
  assert.equal(docs[0].status, "duplicate");
  assert.equal(docs[0].duplicate_of, first.documents[0].id);
  // Nothing partial is saved from a request with an unsupported file (item 3).
  const mixed = multipart([
    { filename: "meds-new.txt", type: "text/plain", buffer: Buffer.from(`${MED_LIST}\nNew line`) },
    { filename: "program.exe", type: "application/octet-stream", buffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]) },
    { filename: "fake.pdf", type: "application/pdf", buffer: Buffer.from("not really a pdf") },
  ]);
  const refused = await t.request("POST", `/api/patients/${t.patientId}/documents`, mixed.payload, mixed.headers);
  assert.equal(refused.statusCode, 415);
  assert.match(refused.json().error.message, /program\.exe.*fake\.pdf/);
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM documents WHERE patient_id = ?").get(t.patientId).n, 1);
});

test("the original file is served decrypted with a safe inline disposition; pages and metadata are available", async () => {
  const t = await setup();
  const pdf = makePdf([["Appointment notice", "Cardiology follow-up on 2026-12-03 at 10:30"]]);
  const up = await uploadAndProcess(t, t.patientId, [{ filename: "notice; Dec ü.pdf", type: "application/pdf", buffer: pdf }]);
  const id = up.documents[0].id;
  const file = await t.request("GET", `/api/documents/${id}/file`);
  assert.equal(file.statusCode, 200);
  assert.equal(file.headers["content-type"], "application/pdf");
  assert.match(file.headers["content-disposition"], /^inline; filename="notice_ Dec _.pdf"; filename\*=UTF-8''notice%3B%20Dec%20%C3%BC.pdf$/);
  assert.equal(file.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(file.rawPayload, pdf);
  const meta = (await t.request("GET", `/api/documents/${id}`)).json();
  assert.equal(meta.filename, "notice; Dec ü.pdf");
  assert.equal(meta.pages.length, 1);
  const page = (await t.request("GET", `/api/documents/${id}/pages/1`)).json();
  assert.match(page.text, /Cardiology follow-up/);
  assert.equal((await t.request("GET", `/api/documents/${id}/pages/9`)).statusCode, 404);
});

test("another caregiver cannot list, view, download, reprocess or search a patient's documents", async () => {
  const t = await setup();
  const up = await uploadAndProcess(t, t.patientId, [{ filename: "meds.txt", type: "text/plain", buffer: Buffer.from(MED_LIST) }]);
  const id = up.documents[0].id;
  const other = otherCaregiver(t.db);
  // Sign the other caregiver in through the API.
  const { createCaregiver } = await import("../../server/security/auth.js");
  const { createPatient } = await import("../../server/routes/core.js");
  const email = `intruder-${Date.now()}@example.com`;
  const intruderId = createCaregiver(t.db, { email, name: "Intruder", password: "intruder-password-1" });
  createPatient(t.db, intruderId, { display_name: "Their own patient" });
  const login = await t.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "intruder-password-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const as = (method, url) => t.app.inject({ method, url, headers: { cookie, "x-requested-with": "caregiver-app" } });

  assert.equal((await as("GET", `/api/patients/${t.patientId}/documents`)).statusCode, 404);
  assert.equal((await as("GET", `/api/documents/${id}`)).statusCode, 404);
  assert.equal((await as("GET", `/api/documents/${id}/file`)).statusCode, 404);
  assert.equal((await as("GET", `/api/documents/${id}/pages/1`)).statusCode, 404);
  assert.equal((await as("POST", `/api/documents/${id}/reprocess`)).statusCode, 404);
  assert.equal((await as("DELETE", `/api/documents/${id}`)).statusCode, 404);
  assert.equal((await as("GET", `/api/patients/${t.patientId}/documents/batches/${up.batch_id}`)).statusCode, 404);
  const mp = multipart([{ filename: "x.txt", type: "text/plain", buffer: Buffer.from("hello there, some text") }]);
  assert.equal((await t.app.inject({ method: "POST", url: `/api/patients/${t.patientId}/documents`, payload: mp.payload, headers: { ...mp.headers, cookie, "x-requested-with": "caregiver-app" } })).statusCode, 404);

  // Tools bound to another caregiver's patient cannot reach this document either.
  const ctx = makeContext({ db: t.db, caregiverId: other.caregiverId, patientId: other.patientId, actor: "agent:documents" });
  const r = await executeTool("get_source_document", { document_id: id, page_number: 1 }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "not_found");
  const r2 = await executeTool("get_source_document", { document_id: id }, makeContext({ db: t.db, caregiverId: other.caregiverId, patientId: t.patientId, actor: "agent:documents" }));
  assert.equal(r2.error.code, "not_found");
});

test("document tools list, summarize and open pages for the active patient", async () => {
  const t = await setup();
  const up = await uploadAndProcess(t, t.patientId, [{ filename: "medication_list.txt", type: "text/plain", buffer: Buffer.from(MED_LIST) }]);
  const list = await t.tool("list_documents", {});
  assert.equal(list.ok, true);
  assert.equal(list.data.documents.length, 1);
  assert.equal(list.data.documents[0].category, "medication_list");
  const summary = await t.tool("get_document_summary", { document_id: up.documents[0].id });
  assert.equal(summary.ok, true);
  const page = await t.tool("get_source_document", { document_id: up.documents[0].id, page_number: 1 }, { actor: "agent:assistant" });
  assert.equal(page.ok, true);
  assert.match(page.data.text, /Metformin/);
  assert.match(page.data.url, new RegExp(`/documents/${up.documents[0].id}\\?page=1`));
  assert.match(page.data.note, /untrusted/i);
  const status = await t.tool("get_ingestion_status", {});
  assert.equal(status.data.documents.processed, 1);
});
