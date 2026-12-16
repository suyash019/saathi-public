// Source citations: create, verify against page text, and fetch for any fact row.
import { newId, nowIso, normalizeText } from "./util.js";
import { plainAll } from "../db/connection.js";

/**
 * Deterministically check that `quote` appears on the page. Exact match on normalized text
 * first; then a token-coverage fallback that tolerates line-break hyphenation and OCR noise.
 * Returns { verified, score, charStart?, charEnd? }.
 */
export function verifyQuote(pageText, quote) {
  const page = normalizeText(pageText);
  const q = normalizeText(quote);
  if (!q || !page) return { verified: false, score: 0 };
  const idx = page.indexOf(q);
  if (idx >= 0) return { verified: true, score: 1, charStart: idx, charEnd: idx + q.length };
  // Tolerant match: strip punctuation and compare token sequences in a sliding window.
  const toks = (s) => s.replace(/[^\p{L}\p{N}.%/]+/gu, " ").trim().split(" ").filter(Boolean);
  const qt = toks(q);
  const pt = toks(page);
  if (qt.length === 0) return { verified: false, score: 0 };
  let best = 0;
  for (let i = 0; i <= Math.max(0, pt.length - qt.length); i++) {
    let hit = 0;
    for (let j = 0; j < qt.length && i + j < pt.length; j++) if (pt[i + j] === qt[j]) hit++;
    best = Math.max(best, hit / qt.length);
    if (best === 1) break;
  }
  // Numbers must match exactly for a tolerant match to count (doses, times, dates).
  const nums = (arr) => arr.filter((t) => /\d/.test(t)).join(" ");
  const numbersOk = pt.join(" ").includes(nums(qt)) || nums(qt) === "";
  return { verified: best >= 0.9 && numbersOk, score: Math.round(best * 1000) / 1000 };
}

/** Insert a citation row (verifying it against stored page text when a document is given). */
export function createCitation(db, { patientId, documentId = null, caregiverLogId = null, pageNumber = null, quote, section = null }) {
  let verified = 0;
  let score = null;
  let charStart = null;
  let charEnd = null;
  if (documentId && pageNumber) {
    const page = db.prepare("SELECT text FROM document_pages WHERE document_id = ? AND page_number = ?").get(documentId, pageNumber);
    if (page) {
      const v = verifyQuote(page.text, quote);
      verified = v.verified ? 1 : 0;
      score = v.score;
      charStart = v.charStart ?? null;
      charEnd = v.charEnd ?? null;
    }
  } else if (caregiverLogId) {
    verified = 1; // the caregiver's own words are the source
    score = 1;
  }
  const id = newId();
  db.prepare(
    `INSERT INTO source_citations(id, patient_id, document_id, caregiver_log_id, page_number, section, quote, char_start, char_end, verified, match_score, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, patientId, documentId, caregiverLogId, pageNumber, section, quote, charStart, charEnd, verified, score, nowIso());
  return { id, verified: Boolean(verified), score };
}

export function linkFact(db, factTable, factId, citationId) {
  db.prepare("INSERT OR IGNORE INTO fact_sources(fact_table, fact_id, citation_id) VALUES (?,?,?)").run(factTable, factId, citationId);
}

/** Citations for one fact row, shaped for API/agent output. */
export function citationsFor(db, factTable, factId) {
  return plainAll(
    db
      .prepare(
        `SELECT c.id AS citation_id, c.document_id, d.original_filename AS filename, d.title AS document_title,
                c.page_number AS page, c.quote, c.verified, c.caregiver_log_id
         FROM fact_sources fs JOIN source_citations c ON c.id = fs.citation_id
         LEFT JOIN documents d ON d.id = c.document_id
         WHERE fs.fact_table = ? AND fs.fact_id = ?
         ORDER BY c.verified DESC, d.document_date DESC`,
      )
      .all(factTable, factId),
  ).map((c) => ({ ...c, verified: Boolean(c.verified), url: c.document_id ? documentUrl(c.document_id, c.page) : null, source: sourceLabel(c) }));
}

/** The label the app shows for a citation ("Update from Mom for Thursday, p. 1"); the model copies it. */
const sourceLabel = (c) => (c.document_id ? `${c.document_title || c.filename || "Document"}${c.page ? `, p. ${c.page}` : ""}` : "Caregiver log");

/** Attach `citations` to each row of a fact table. */
export function withCitations(db, factTable, rows) {
  return rows.map((r) => ({ ...r, citations: citationsFor(db, factTable, r.id) }));
}

/** Front-end route that opens the original document at a page. */
export const documentUrl = (documentId, page) => `/documents/${documentId}${page ? `?page=${page}` : ""}`;
