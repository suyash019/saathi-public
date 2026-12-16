// Document routes: multi-file upload, listing/search, batch progress, metadata, original file,
// page text, reprocess and delete. Every route checks that the signed-in caregiver may access the
// document's patient (404 otherwise, identical for "missing" and "not yours").
import { z } from "zod";
import { assertPatientAccess } from "../security/auth.js";
import { makeContext } from "../tools/registry.js";
import { requestContext } from "../app.js";
import { badRequest, notFound, AppError } from "../lib/util.js";
import { ingestFiles, readDocumentFile, reprocessDocument, deleteDocument } from "../ingestion/index.js";
import { CATEGORY_IDS } from "../ingestion/categories.js";
import { detectMediaType } from "../ingestion/extract-text.js";
import { uploadLimits, mbLabel } from "../ingestion/limits.js";
import { listDocuments, documentRow, documentDetail, pageOf, batchStatus } from "../ingestion/queries.js";


/** ASCII-safe inline Content-Disposition with an RFC 5987 UTF-8 filename. */
export function contentDisposition(filename, type = "inline") {
  const ascii = String(filename).replace(/[^\x20-\x7e]/g, "_").replace(/["\\;\r\n]/g, "_") || "document";
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export default async function documentRoutes(app) {
  const db = app.db;

  /** Document by id, after checking the caregiver may access its patient. */
  function accessibleDocument(req) {
    const d = documentRow(db, req.params.documentId);
    if (!d) throw notFound("Document not found");
    try {
      assertPatientAccess(db, req.session.caregiver_id, d.patient_id);
    } catch {
      throw notFound("Document not found");
    }
    return d;
  }

  const audit = (req, patientId, action, details, target) => makeContext(requestContext(req, patientId)).audit(action, details, target);

  // Today's uploads and reprocessing runs by this person (UTC day). Counted from the audit log, which
  // deleting a document doesn't change (red-team finding 3: deleting used to reset the quota).
  const usedToday = (caregiverId) => {
    const since = `${new Date().toISOString().slice(0, 10)}T00:00:00`;
    const stored = db.prepare("SELECT COUNT(*) n FROM documents WHERE uploaded_by = ? AND uploaded_at >= ?").get(caregiverId, since).n;
    const audited = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN action = 'documents:upload' THEN COALESCE(json_array_length(details_json, '$.files'), 1) ELSE 1 END), 0) n
         FROM audit_log WHERE caregiver_id = ? AND action IN ('documents:upload', 'documents:reprocess') AND created_at >= ?`,
      )
      .get(caregiverId, since).n;
    return Math.max(stored, audited);
  };

  // ------------------------------------------------------------ upload (many files at once)
  app.post("/api/patients/:patientId/documents", async (req, reply) => {
    const patient = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    if (!req.isMultipart()) throw badRequest("Send the files as multipart/form-data");
    // The whole request is checked before anything is stored: one bad file refuses all of it.
    const lim = uploadLimits();
    const files = [];
    let total = 0;
    try {
      for await (const part of req.parts({ limits: { fileSize: lim.maxFileBytes, files: lim.maxFiles } })) {
        if (part.type !== "file") continue;
        try {
          const buffer = await part.toBuffer();
          total += buffer.length;
          if (total > lim.maxRequestBytes) throw new AppError(413, "too_large", `One upload can be at most ${mbLabel(lim.maxRequestBytes)}. Upload the documents in smaller groups. Nothing was saved.`);
          files.push({ filename: part.filename, mediaType: part.mimetype, buffer });
        } catch (e) {
          if (e instanceof AppError) throw e;
          if (e?.code === "FST_REQ_FILE_TOO_LARGE") throw new AppError(413, "too_large", `"${part.filename}" is larger than ${mbLabel(lim.maxFileBytes)}. Nothing was saved.`);
          throw e;
        }
      }
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (e?.code === "FST_FILES_LIMIT") throw badRequest(`Upload at most ${lim.maxFiles} files at a time. Nothing was saved.`);
      throw badRequest("The upload could not be read. Please try again.");
    }
    if (!files.length) throw badRequest("No files were uploaded");
    const unsupported = files.filter((f) => f.buffer.length && !detectMediaType(f.buffer, f.filename));
    if (unsupported.length)
      throw new AppError(415, "unsupported_type", `${unsupported.map((f) => `"${f.filename}"`).join(", ")} can't be uploaded. Upload PDF, Word (.docx), JPEG, PNG, plain text or email (.eml) files. Nothing was saved.`);
    const today = usedToday(req.session.caregiver_id);
    if (today + files.length > lim.dailyFiles) throw new AppError(429, "daily_upload_limit", `You can upload ${lim.dailyFiles} files a day. Please try again tomorrow. Nothing was saved.`);
    const result = await ingestFiles({ db, caregiverId: req.session.caregiver_id, patientId: patient.id, files, services: app.services });
    const documents = result.documents;
    audit(req, patient.id, "documents:upload", { batch_id: result.batchId, files: documents.map((d) => ({ filename: d.filename, status: d.status })) });
    reply.status(202);
    return { batch_id: result.batchId, documents };
  });

  // ------------------------------------------------------------ list / search
  app.get("/api/patients/:patientId/documents", async (req) => {
    const patient = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    const q = z
      .object({
        category: z.enum(CATEGORY_IDS).optional(),
        search: z.string().max(200).optional(),
        content: z.string().max(500).optional(),
        semantic: z.string().max(500).optional(),
      })
      .safeParse(req.query ?? {});
    if (!q.success) throw badRequest("Invalid filters");
    const documents = await listDocuments(db, patient.id, q.data);
    return { documents, onboarding_status: patient.onboarding_status };
  });

  app.get("/api/patients/:patientId/documents/batches/:batchId", async (req) => {
    const patient = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    return batchStatus(db, patient.id, req.params.batchId);
  });

  // ------------------------------------------------------------ one document
  app.get("/api/documents/:documentId", async (req) => documentDetail(db, accessibleDocument(req)));

  app.get("/api/documents/:documentId/file", async (req, reply) => {
    const d = accessibleDocument(req);
    let buf;
    try {
      buf = readDocumentFile(d);
    } catch {
      throw new AppError(410, "file_unavailable", "The original file is unavailable, please check.");
    }
    const type = d.media_type === "text/plain" ? "text/plain; charset=utf-8" : d.media_type;
    reply
      .header("content-type", type)
      .header("content-length", buf.length)
      // Always a download, except a PDF opened in the app's own viewer (SAATHI_INLINE_PDF=0 makes it a download too).
      .header("content-disposition", contentDisposition(d.original_filename, d.media_type === "application/pdf" && uploadLimits().inlinePdf && !req.query?.download ? "inline" : "attachment"))
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "private, no-store")
      .header("x-frame-options", "SAMEORIGIN");
    // PDFs need the browser's viewer; everything else is rendered without scripts.
    if (d.media_type !== "application/pdf") reply.header("content-security-policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    return reply.send(buf);
  });

  app.get("/api/documents/:documentId/pages/:n", async (req) => {
    const d = accessibleDocument(req);
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1) throw badRequest("Page must be a positive integer");
    return pageOf(db, d, n);
  });

  app.post("/api/documents/:documentId/reprocess", async (req, reply) => {
    const d = accessibleDocument(req);
    if (d.status === "processing") throw new AppError(409, "conflict", "The document is being processed already.");
    const lim = uploadLimits();
    if (usedToday(req.session.caregiver_id) + 1 > lim.dailyFiles) throw new AppError(429, "daily_upload_limit", `You can upload or reprocess ${lim.dailyFiles} files a day. Please try again tomorrow.`);
    const r = await reprocessDocument({ db, documentId: d.id, services: app.services });
    audit(req, d.patient_id, "documents:reprocess", { document_id: d.id }, { table: "documents", id: d.id });
    reply.status(202);
    return r;
  });

  app.delete("/api/documents/:documentId", async (req) => {
    const d = accessibleDocument(req);
    if (d.status === "processing") throw new AppError(409, "conflict", "The document is being processed. Try again when it finishes.");
    const r = deleteDocument({ db, documentId: d.id });
    audit(req, d.patient_id, "documents:delete", { document_id: d.id, filename: d.original_filename, ...r }, { table: "documents", id: d.id });
    return r;
  });
}
