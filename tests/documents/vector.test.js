// Vector store and hybrid search: patient isolation, chunking, deletion, provider fallback.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { useTempDocumentsDir, uploadAndProcess } from "./doc-helpers.js";
import { setExtractorForTests } from "../../server/ingestion/index.js";
import { searchChunks, chunkPages, getVectorStore, indexDocumentChunks, deleteDocumentChunks } from "../../server/vector/store.js";
import { localEmbed, cosine, embedTexts, resetEmbeddingHealth, LOCAL_DIM } from "../../server/vector/embeddings.js";
import { config } from "../../server/config.js";

useTempDocumentsDir();
setExtractorForTests(null);
after(() => resetEmbeddingHealth());

const GLUCOSE = "Check blood glucose twice daily at 07:15 before breakfast and 17:45 before supper. Call the nurse if below 70 or above 300.";
const OTHER = "Walk with the rolling walker three times a day. Keep walkways clear of rugs and cords.";

test("search returns only the active patient's chunks, ranked by meaning and keywords", async () => {
  const t = await setup({ patients: 2 });
  const [p1, p2] = t.patientIds;
  await uploadAndProcess(t, p1, [
    { filename: "monitoring.txt", type: "text/plain", buffer: Buffer.from(GLUCOSE) },
    { filename: "mobility.txt", type: "text/plain", buffer: Buffer.from(OTHER) },
  ]);
  await uploadAndProcess(t, p2, [{ filename: "other-glucose.txt", type: "text/plain", buffer: Buffer.from(`${GLUCOSE} Patient two copy.`) }]);

  const hits = await searchChunks({ db: t.db, patientId: p1, query: "when do I check her blood sugar", k: 5 });
  assert.ok(hits.length >= 1);
  const own = new Set(t.db.prepare("SELECT id FROM documents WHERE patient_id = ?").all(p1).map((r) => r.id));
  assert.ok(hits.every((h) => own.has(h.document_id)), "no other patient's chunks");
  const top = t.db.prepare("SELECT original_filename FROM documents WHERE id = ?").get(hits[0].document_id).original_filename;
  assert.equal(top, "monitoring.txt");
  assert.equal(hits[0].page, 1);

  const p2hits = await searchChunks({ db: t.db, patientId: p2, query: "blood glucose", k: 5 });
  assert.ok(p2hits.length >= 1);
  assert.ok(p2hits.every((h) => !own.has(h.document_id)));

  // The tool is bound to the active patient and returns citations.
  const r = await t.tool("search_patient_documents", { query: "blood glucose before breakfast" }, { patientId: p2 });
  assert.equal(r.ok, true);
  assert.ok(r.data.results.every((x) => x.filename === "other-glucose.txt"));
  assert.match(r.data.results[0].citation.url, /\?page=1$/);

  // Semantic listing through the route.
  const list = (await t.request("GET", `/api/patients/${p1}/documents?semantic=${encodeURIComponent("sugar check")}`)).json();
  assert.equal(list.documents[0].filename, "monitoring.txt");
  assert.ok(list.documents[0].matches.length >= 1);
});

test("deleting a document removes its chunks from search", async () => {
  const t = await setup();
  const up = await uploadAndProcess(t, t.patientId, [{ filename: "monitoring.txt", type: "text/plain", buffer: Buffer.from(GLUCOSE) }]);
  const id = up.documents[0].id;
  const s = getVectorStore();
  assert.ok(s.db.prepare("SELECT COUNT(*) n FROM chunks WHERE document_id = ?").get(id).n > 0);
  const del = await t.request("DELETE", `/api/documents/${id}`);
  assert.equal(del.statusCode, 200);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM chunks WHERE document_id = ?").get(id).n, 0);
  assert.deepEqual(await searchChunks({ db: t.db, patientId: t.patientId, query: "blood glucose", k: 5 }), []);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM document_pages WHERE document_id = ?").get(id).n, 0);
});

test("reprocessing replaces chunks instead of duplicating them", async () => {
  const t = await setup();
  const up = await uploadAndProcess(t, t.patientId, [{ filename: "monitoring.txt", type: "text/plain", buffer: Buffer.from(GLUCOSE) }]);
  const id = up.documents[0].id;
  const s = getVectorStore();
  const before = s.db.prepare("SELECT COUNT(*) n FROM chunks WHERE document_id = ?").get(id).n;
  const r = await t.request("POST", `/api/documents/${id}/reprocess`);
  assert.equal(r.statusCode, 202);
  const { processPendingDocuments } = await import("../../server/ingestion/index.js");
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM chunks WHERE document_id = ?").get(id).n, before);
  assert.equal(t.db.prepare("SELECT status FROM documents WHERE id = ?").get(id).status, "processed");
});

test("chunks keep page numbers and overlap; the local embedder is deterministic", () => {
  const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} about medication timing and meals.`).join(" ");
  const chunks = chunkPages([
    { page_number: 1, text: long },
    { page_number: 2, text: "Short second page." },
  ]);
  assert.ok(chunks.filter((c) => c.page === 1).length >= 3);
  assert.ok(chunks.every((c) => c.text.length <= 1000));
  const [a, b] = chunks;
  assert.ok(a.text.slice(-80).split(" ").some((w) => w.length > 3 && b.text.slice(0, 250).includes(w)), "consecutive chunks overlap");
  assert.equal(chunks.at(-1).page, 2);
  const v1 = localEmbed("blood glucose check");
  assert.equal(v1.length, LOCAL_DIM);
  assert.deepEqual(Array.from(v1), Array.from(localEmbed("blood glucose check")));
  assert.ok(cosine(v1, localEmbed("check her blood sugar")) > cosine(v1, localEmbed("laundry on Monday")));
});

test("an unreachable embeddings provider falls back to the local embedder and says so", async () => {
  const prev = { ...config.embeddings };
  config.embeddings.provider = "ollama";
  config.embeddings.ollamaBaseUrl = "http://127.0.0.1:9"; // nothing listens on the discard port
  resetEmbeddingHealth();
  try {
    const r = await embedTexts(["hello world"]);
    assert.equal(r.provider, "local");
    assert.equal(r.fallback.from, "ollama");
    const idx = await indexDocumentChunks({ patientId: "p-fallback", documentId: "d-fallback", pages: [{ page_number: 1, text: "fallback text" }] });
    assert.equal(idx.provider, "local");
    assert.equal(idx.fallback.from, "ollama");
    deleteDocumentChunks("d-fallback");
  } finally {
    Object.assign(config.embeddings, prev);
    resetEmbeddingHealth();
  }
});
