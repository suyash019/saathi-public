// Vector store for document chunks, in a SEPARATE SQLite file (config.vectorDbPath) using the
// sqlite-vec extension (vec0 virtual tables, cosine distance, partitioned by patient_id).
// If the extension cannot load, embeddings are stored as BLOBs and searched by brute-force cosine.
//
// Every chunk is indexed with the local hashing embedder (so search keeps working when a remote
// provider is down) and, when configured and reachable, with the remote provider as well.
// searchChunks() fuses full-text search (document_pages_fts in the main DB) with vector search by
// reciprocal rank and is strictly filtered by patient_id.
import { DatabaseSync } from "node:sqlite";
import { uploadLimits } from "../ingestion/limits.js";
import * as sqliteVec from "sqlite-vec";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { embedTexts, localEmbed, cosine, tokenize, LOCAL_DIM } from "./embeddings.js";

const CHUNK_SIZE = 1000;
const CHUNK_OVERLAP = 150;
const RRF_K = 60;

let store = null;

export function openVectorStore(file) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { allowExtension: true });
  let vec = false;
  let vecError = null;
  try {
    if (process.env.VECTOR_DISABLE_EXTENSION === "1") throw new Error("disabled by VECTOR_DISABLE_EXTENSION");
    // getLoadablePath() throws when the platform package is missing; that only disables vec0.
    db.loadExtension(sqliteVec.getLoadablePath());
    vec = true;
  } catch (e) {
    vecError = e?.message || String(e);
  }
  try {
    db.enableLoadExtension?.(false);
  } catch {
    /* older node */
  }
  db.exec(`
    PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS spaces (id INTEGER PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, dim INTEGER NOT NULL, UNIQUE(provider, model, dim));
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY, patient_id TEXT NOT NULL, document_id TEXT NOT NULL, page INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(document_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_patient ON chunks(patient_id);
    CREATE TABLE IF NOT EXISTS chunk_vectors (chunk_id INTEGER NOT NULL, space_id INTEGER NOT NULL, embedding BLOB, PRIMARY KEY (chunk_id, space_id));
  `);
  return { db, vec, vecError, file };
}

/** The process-wide vector store (in-memory under NODE_ENV=test). */
export function getVectorStore() {
  if (!store) store = openVectorStore(config.isTest ? ":memory:" : config.vectorDbPath);
  return store;
}
export function setVectorStore(s) {
  store = s;
}

function spaceId(s, provider, model, dim) {
  const row = s.db.prepare("SELECT id FROM spaces WHERE provider = ? AND model = ? AND dim = ?").get(provider, model, dim);
  if (row) return row.id;
  const id = Number(s.db.prepare("INSERT INTO spaces(provider, model, dim) VALUES (?,?,?)").run(provider, model, dim).lastInsertRowid);
  if (s.vec) s.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS vec_space_${id} USING vec0(embedding float[${dim}] distance_metric=cosine, patient_id text partition key)`);
  return id;
}

/** Split page text into ~1000-character chunks with overlap, keeping page numbers. */
export function chunkPages(pages, { size = CHUNK_SIZE, overlap = CHUNK_OVERLAP } = {}) {
  const out = [];
  for (const p of pages) {
    const text = String(p.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    let start = 0;
    let idx = 0;
    while (start < text.length) {
      let end = Math.min(text.length, start + size);
      if (end < text.length) {
        const space = text.lastIndexOf(" ", end);
        if (space > start + size * 0.6) end = space;
      }
      out.push({ page: p.page_number, chunk_index: idx++, text: text.slice(start, end).trim() });
      if (end >= text.length) break;
      let next = end - overlap;
      const sp = text.indexOf(" ", next);
      if (sp > 0 && sp < end) next = sp + 1;
      start = Math.max(next, start + 1);
    }
  }
  return out;
}

const blob = (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b) => new Float32Array(new Uint8Array(b).buffer);

function insertVectors(s, sid, patientId, ids, vectors) {
  const link = s.db.prepare("INSERT OR REPLACE INTO chunk_vectors(chunk_id, space_id, embedding) VALUES (?,?,?)");
  const ins = s.vec ? s.db.prepare(`INSERT INTO vec_space_${sid}(rowid, embedding, patient_id) VALUES (?,?,?)`) : null;
  ids.forEach((id, i) => {
    if (ins) {
      ins.run(BigInt(id), vectors[i], patientId);
      link.run(id, sid, null);
    } else {
      link.run(id, sid, blob(vectors[i]));
    }
  });
}

/**
 * Replace a document's chunks and embeddings.
 * @returns {Promise<{ chunks:number, provider:string, fallback?:object, vectorExtension:boolean }>}
 */
export async function indexDocumentChunks({ patientId, documentId, pages }) {
  const s = getVectorStore();
  deleteDocumentChunks(documentId);
  // At most SAATHI_MAX_CHUNKS_PER_DOCUMENT chunks are indexed per document.
  const chunks = chunkPages(pages).slice(0, uploadLimits().maxChunks);
  if (!chunks.length) return { chunks: 0, provider: "none", vectorExtension: s.vec };
  // Embed before writing (remote providers are async); then write everything in one transaction.
  const local = chunks.map((c) => localEmbed(c.text));
  let remote = null;
  if (config.embeddings.provider !== "local") remote = await embedTexts(chunks.map((c) => c.text), { inputType: "document" });
  const now = new Date().toISOString();
  s.db.exec("BEGIN");
  try {
    const ins = s.db.prepare("INSERT INTO chunks(patient_id, document_id, page, chunk_index, text, created_at) VALUES (?,?,?,?,?,?)");
    const ids = chunks.map((c) => Number(ins.run(patientId, documentId, c.page, c.chunk_index, c.text, now).lastInsertRowid));
    insertVectors(s, spaceId(s, "local", "hashing-v1", LOCAL_DIM), patientId, ids, local);
    if (remote && remote.provider !== "local") insertVectors(s, spaceId(s, remote.provider, remote.model, remote.dim), patientId, ids, remote.vectors);
    s.db.exec("COMMIT");
  } catch (e) {
    s.db.exec("ROLLBACK");
    throw e;
  }
  const provider = remote && remote.provider !== "local" ? `${remote.provider}+local` : "local";
  return { chunks: chunks.length, provider, ...(remote?.fallback ? { fallback: remote.fallback } : {}), vectorExtension: s.vec };
}

/** Remove a document's chunks and vectors (document deleted or reprocessed). */
export function deleteDocumentChunks(documentId) {
  const s = getVectorStore();
  const ids = s.db.prepare("SELECT id FROM chunks WHERE document_id = ?").all(documentId).map((r) => r.id);
  if (!ids.length) return 0;
  const spaces = s.db.prepare("SELECT id FROM spaces").all().map((r) => r.id);
  s.db.exec("BEGIN");
  try {
    for (const id of ids) {
      if (s.vec) for (const sid of spaces) s.db.prepare(`DELETE FROM vec_space_${sid} WHERE rowid = ?`).run(BigInt(id));
      s.db.prepare("DELETE FROM chunk_vectors WHERE chunk_id = ?").run(id);
    }
    s.db.prepare("DELETE FROM chunks WHERE document_id = ?").run(documentId);
    s.db.exec("COMMIT");
  } catch (e) {
    s.db.exec("ROLLBACK");
    throw e;
  }
  return ids.length;
}

function vectorSearch(s, sid, patientId, qvec, k) {
  if (s.vec) {
    return s.db
      .prepare(`SELECT rowid AS id, distance FROM vec_space_${sid} WHERE embedding MATCH ? AND k = ? AND patient_id = ? ORDER BY distance`)
      .all(qvec, k, patientId)
      .map((r) => ({ id: Number(r.id), score: 1 - r.distance }));
  }
  const rows = s.db
    .prepare("SELECT cv.chunk_id AS id, cv.embedding FROM chunk_vectors cv JOIN chunks c ON c.id = cv.chunk_id WHERE cv.space_id = ? AND c.patient_id = ?")
    .all(sid, patientId);
  return rows
    .map((r) => ({ id: r.id, score: cosine(qvec, fromBlob(r.embedding)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/** FTS5 query string from free text: quoted terms OR-ed together (no user syntax passes through). */
export function ftsQuery(query, { mode = "or" } = {}) {
  const terms = [...new Set(tokenize(query).filter((t) => t.length >= 2))].slice(0, 12);
  if (!terms.length) return null;
  return terms.map((t) => `"${t.replace(/"/g, "")}"${t.length >= 4 ? "*" : ""}`).join(mode === "and" ? " AND " : " OR ");
}

/**
 * Hybrid search over the patient's document chunks.
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync} p.db   main database (FTS + document ownership)
 * @param {string} p.patientId
 * @param {string} p.query
 * @param {number} [p.k]
 * @returns {Promise<{document_id:string, page:number, text:string, score:number}[]>}
 */
export async function searchChunks({ db, patientId, query, k = 8 }) {
  if (!patientId || !query || !String(query).trim()) return [];
  const s = getVectorStore();
  const want = Math.max(1, Math.min(50, k));
  const pool = Math.max(want * 3, 20);
  const lists = [];

  // Vector: always the local space; plus the remote provider's space when it answers.
  const localSid = s.db.prepare("SELECT id FROM spaces WHERE provider = 'local' AND dim = ?").get(LOCAL_DIM)?.id;
  if (localSid) lists.push(vectorSearch(s, localSid, patientId, localEmbed(query), pool));
  if (config.embeddings.provider !== "local") {
    const q = await embedTexts([query], { inputType: "query" });
    if (q.provider !== "local") {
      const sid = s.db.prepare("SELECT id FROM spaces WHERE provider = ? AND model = ? AND dim = ?").get(q.provider, q.model, q.dim)?.id;
      if (sid) lists.push(vectorSearch(s, sid, patientId, q.vectors[0], pool));
    }
  }

  // Full text (main DB): page hits mapped to the best-matching chunk on that page.
  const fq = ftsQuery(query);
  const pageText = new Map();
  if (fq) {
    let hits = [];
    try {
      hits = db
        .prepare(
          `SELECT dp.document_id, dp.page_number, dp.text, bm25(document_pages_fts) AS rank
           FROM document_pages_fts JOIN document_pages dp ON dp.rowid = document_pages_fts.rowid
           WHERE document_pages_fts MATCH ? AND dp.patient_id = ? ORDER BY rank LIMIT ?`,
        )
        .all(fq, patientId, pool);
    } catch {
      hits = [];
    }
    const qterms = new Set(tokenize(query));
    const ftsList = [];
    for (const h of hits) {
      const chunks = s.db.prepare("SELECT id, text FROM chunks WHERE document_id = ? AND page = ? AND patient_id = ?").all(h.document_id, h.page_number, patientId);
      if (chunks.length) {
        let best = chunks[0];
        let bestScore = -1;
        for (const c of chunks) {
          const sc = tokenize(c.text).filter((t) => qterms.has(t)).length;
          if (sc > bestScore) [best, bestScore] = [c, sc];
        }
        ftsList.push({ id: best.id, score: -h.rank });
      } else {
        const key = `page:${h.document_id}:${h.page_number}`;
        pageText.set(key, { document_id: h.document_id, page: h.page_number, text: excerpt(h.text, qterms) });
        ftsList.push({ id: key, score: -h.rank });
      }
    }
    lists.push(ftsList);
  }

  // Reciprocal rank fusion.
  const fused = new Map();
  for (const list of lists) list.forEach((r, i) => fused.set(r.id, (fused.get(r.id) || 0) + 1 / (RRF_K + i + 1)));
  const ranked = [...fused.entries()].sort((a, b) => b[1] - a[1]);

  // Only documents that still exist and belong to this patient.
  const owned = new Set(db.prepare("SELECT id FROM documents WHERE patient_id = ?").all(patientId).map((r) => r.id));
  const out = [];
  for (const [id, score] of ranked) {
    let row;
    if (typeof id === "string") row = pageText.get(id);
    else row = s.db.prepare("SELECT document_id, page, text FROM chunks WHERE id = ? AND patient_id = ?").get(id, patientId);
    if (!row || !owned.has(row.document_id)) continue;
    out.push({ document_id: row.document_id, page: row.page, text: row.text, score: Math.round(score * 10000) / 10000 });
    if (out.length >= want) break;
  }
  return out;
}

function excerpt(text, qterms, len = 600) {
  const t = String(text).replace(/\s+/g, " ");
  const lower = t.toLowerCase();
  let at = 0;
  for (const q of qterms) {
    const i = lower.indexOf(q);
    if (i >= 0) {
      at = Math.max(0, i - 150);
      break;
    }
  }
  return t.slice(at, at + len);
}

export function vectorStoreInfo() {
  const s = getVectorStore();
  return { file: s.file, sqliteVec: s.vec, error: s.vecError, chunks: s.db.prepare("SELECT COUNT(*) n FROM chunks").get().n };
}
