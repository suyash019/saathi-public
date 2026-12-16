// Item 3: upload limits. A request that breaks any rule is refused whole, with a clear message, and
// nothing from it is saved. Types are checked by content. Files are served only through the
// authenticated route with safe headers.
const { test, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { useTempDocumentsDir, makePdf, makeDocx, multipart, TINY_PNG } = await import("./doc-helpers.js");
const { processPendingDocuments } = await import("../../server/ingestion/index.js");

useTempDocumentsDir();
afterEach(() => delete process.env.SAATHI_UPLOAD_DAILY_FILES);

const MB = 1024 * 1024;
const txt = (name, size = 40) => ({ filename: name, type: "text/plain", buffer: Buffer.from(`Note ${name}: ${"x".repeat(Math.max(0, size - 20))}`) });
const jpeg = (size) => {
  const b = Buffer.alloc(size, 0x20);
  b[0] = 0xff, (b[1] = 0xd8), (b[2] = 0xff);
  return { filename: "photo.jpg", type: "image/jpeg", buffer: b };
};
async function upload(t, files) {
  const mp = multipart(files);
  return t.request("POST", `/api/patients/${t.patientId}/documents`, mp.payload, mp.headers);
}
const stored = (t) => t.db.prepare("SELECT COUNT(*) n FROM documents WHERE patient_id = ?").get(t.patientId).n;
const noStack = (r) => assert.doesNotMatch(r.body, /at .*\.js:\d+|SQLITE|stack/i, "no stack trace or SQL");

test("more than 10 files in one request is refused, and nothing is saved", async () => {
  const t = await setup();
  const r = await upload(t, Array.from({ length: 11 }, (_, i) => txt(`n${i}.txt`)));
  assert.equal(r.statusCode, 400, r.body);
  assert.match(r.json().error.message, /at most 10 files/);
  noStack(r);
  assert.equal(stored(t), 0);
});

test("a file over 10 MB, or a request over 25 MB, is refused whole", async () => {
  const t = await setup();
  const big = await upload(t, [txt("ok.txt"), { filename: "big.txt", type: "text/plain", buffer: Buffer.alloc(10 * MB + 10, 0x61) }]);
  assert.equal(big.statusCode, 413, big.body);
  assert.match(big.json().error.message, /10 MB/);
  noStack(big);
  const many = await upload(t, [jpeg(9 * MB), { ...jpeg(9 * MB), filename: "b.jpg" }, { ...jpeg(9 * MB), filename: "c.jpg" }]);
  assert.equal(many.statusCode, 413, many.body);
  assert.match(many.json().error.message, /25 MB/);
  assert.equal(stored(t), 0, "nothing partial was saved");
});

test("types are checked by content: archives, HTML, SVG and programs are refused; PDF, JPEG, PNG, text, .eml and .docx are accepted", async () => {
  const t = await setup();
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0]);
  for (const bad of [
    { filename: "archive.zip", type: "application/zip", buffer: zip },
    { filename: "page.html", type: "text/html", buffer: Buffer.from("<!doctype html><html><script>alert(1)</script></html>") },
    { filename: "notes.txt", type: "text/plain", buffer: Buffer.from("<html><body><script>alert(1)</script></body></html>") },
    { filename: "logo.svg", type: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
    { filename: "program.exe", type: "application/octet-stream", buffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]) },
    { filename: "fake.pdf", type: "application/pdf", buffer: Buffer.from("not really a pdf") },
  ]) {
    const r = await upload(t, [txt("fine.txt"), bad]);
    assert.equal(r.statusCode, 415, `${bad.filename}: ${r.body}`);
    assert.match(r.json().error.message, new RegExp(bad.filename.replace(".", "\\.")));
    noStack(r);
  }
  assert.equal(stored(t), 0);
  const eml = { filename: "school.eml", type: "message/rfc822", buffer: Buffer.from("From: teacher@example.com\r\nTo: mom@example.com\r\nSubject: Today\r\nDate: Thu, 3 Dec 2026 14:00:00 -0500\r\n\r\nHe was tired by 2 PM.\r\n") };
  const ok = await upload(t, [
    { filename: "plan.pdf", type: "application/pdf", buffer: makePdf([["Care plan"]]) },
    { filename: "dot.png", type: "image/png", buffer: TINY_PNG },
    jpeg(2000),
    txt("note.txt"),
    eml,
    { filename: "letter.docx", type: "application/octet-stream", buffer: await makeDocx(["Dear family"]) },
  ]);
  assert.equal(ok.statusCode, 202, ok.body);
  assert.equal(stored(t), 6);
  assert.equal(t.db.prepare("SELECT media_type FROM documents WHERE original_filename = 'school.eml'").get().media_type, "message/rfc822");
});

test("an account can upload 30 files a day; past that, 429 and nothing saved", async () => {
  const t = await setup();
  process.env.SAATHI_UPLOAD_DAILY_FILES = "3";
  assert.equal((await upload(t, [txt("a.txt"), txt("b.txt")])).statusCode, 202);
  const over = await upload(t, [txt("c.txt"), txt("d.txt")]);
  assert.equal(over.statusCode, 429, over.body);
  assert.match(over.json().error.message, /3 files a day/);
  assert.equal(stored(t), 2);
});

test("a 5 MB photo still uploads", async () => {
  const t = await setup();
  const r = await upload(t, [jpeg(5 * MB)]);
  assert.equal(r.statusCode, 202, r.body);
});

test("only the first 30 pages of a file are read", async () => {
  const t = await setup();
  const r = await upload(t, [{ filename: "long.pdf", type: "application/pdf", buffer: makePdf(Array.from({ length: 35 }, (_, i) => [`Page ${i + 1} text about the care plan.`])) }]);
  assert.equal(r.statusCode, 202, r.body);
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  const pages = t.db.prepare("SELECT COUNT(*) n FROM document_pages p JOIN documents d ON d.id = p.document_id WHERE d.patient_id = ?").get(t.patientId).n;
  assert.ok(pages <= 30, `${pages} pages read`);
});

test("files are served only through the signed-in route, as attachments with nosniff and the stored type", async () => {
  const t = await setup();
  const r = await upload(t, [txt("note.txt")]);
  const id = r.json().documents[0].id;
  const file = await t.request("GET", `/api/documents/${id}/file`);
  assert.equal(file.statusCode, 200);
  assert.match(file.headers["content-disposition"], /^attachment/);
  assert.equal(file.headers["x-content-type-options"], "nosniff");
  assert.match(file.headers["content-type"], /^text\/plain/);
  const anon = await t.app.inject({ method: "GET", url: `/api/documents/${id}/file` });
  assert.equal(anon.statusCode, 401);
});

test("deleting documents doesn't reset the daily quota, and reprocessing counts toward it", async () => {
  const t = await setup();
  process.env.SAATHI_UPLOAD_DAILY_FILES = "3";
  const first = await upload(t, [txt("a.txt"), txt("b.txt")]);
  assert.equal(first.statusCode, 202, first.body);
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  const ids = t.db.prepare("SELECT id FROM documents WHERE patient_id = ?").all(t.patientId).map((r) => r.id);
  // One reprocess fits (2 + 1 = 3); the next is over the limit.
  assert.equal((await t.request("POST", `/api/documents/${ids[0]}/reprocess`)).statusCode, 202);
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  const again = await t.request("POST", `/api/documents/${ids[0]}/reprocess`);
  assert.equal(again.statusCode, 429, again.body);
  for (const id of ids) assert.equal((await t.request("DELETE", `/api/documents/${id}`)).statusCode, 200);
  assert.equal(stored(t), 0);
  const after = await upload(t, [txt("c.txt")]);
  assert.equal(after.statusCode, 429, "the quota counts uploads, not documents that still exist");
});
