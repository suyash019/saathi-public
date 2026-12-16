// Helpers for document tests: tiny hand-written PDFs, minimal DOCX files, multipart bodies,
// a temporary encrypted-documents directory, and an awaited upload.
import { mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import "../helpers.js"; // sets the test environment before any server module (config) loads
import { config } from "../../server/config.js";

/** Keep encrypted test uploads out of the repository's data directory. */
export function useTempDocumentsDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "saathi-docs-test-"));
  const prev = config.documentsDir;
  config.documentsDir = dir;
  after(() => {
    config.documentsDir = prev;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * Minimal valid PDF. Each page is an array of text lines; an empty array makes an image-only
 * ("scanned") page with no text layer.
 */
export function makePdf(pages) {
  const objs = [];
  const add = (s) => {
    objs.push(s);
    return objs.length;
  };
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  const esc = (t) => t.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  for (const lines of pages) {
    const content = lines.length ? `BT /F1 11 Tf 14 TL 72 720 Td\n${lines.map((l) => `(${esc(l)}) Tj T*`).join("\n")}\nET` : "0.5 g 72 500 300 200 re f";
    const c = add(`<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Minimal .docx with paragraphs; the string "<<PAGEBREAK>>" inserts an explicit page break. */
export async function makeDocx(paragraphs) {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const x = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  const body = paragraphs.map((p) => (p === "<<PAGEBREAK>>" ? `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` : `<w:p><w:r><w:t xml:space="preserve">${x(p)}</w:t></w:r></w:p>`)).join("");
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

/** 1x1 PNG (no text). */
export const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** multipart/form-data body for app.inject. */
export function multipart(files) {
  const boundary = `----saathitest${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const f of files) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.filename}"\r\nContent-Type: ${f.type || "application/octet-stream"}\r\n\r\n`));
    chunks.push(Buffer.isBuffer(f.buffer) ? f.buffer : Buffer.from(f.buffer));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

/** Upload through the route and wait for processing to finish. */
export async function uploadAndProcess(t, patientId, files) {
  const { processPendingDocuments } = await import("../../server/ingestion/index.js");
  const mp = multipart(files);
  const res = await t.request("POST", `/api/patients/${patientId}/documents`, mp.payload, mp.headers);
  if (res.statusCode !== 202) throw new Error(`upload failed ${res.statusCode}: ${res.body}`);
  await processPendingDocuments({ db: t.db, patientId });
  return res.json();
}
