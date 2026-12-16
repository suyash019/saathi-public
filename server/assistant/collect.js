// Turn tool calls into what the UI shows: deduped citations, a short tool trace and the
// schedule proposals created during a turn. Everything here is deterministic.
import { plainAll } from "../db/connection.js";
import { normalizeText, parseJson } from "../lib/util.js";
import { documentUrl } from "../lib/citations.js";
import { memberAttribution } from "../family/attribution.js";

const LABEL_FIELDS = ["name", "substance", "item", "title", "generic_name", "brand_name", "description", "event", "goal", "precaution", "relationship", "precaution", "entity_key"];
const STOP = new Set(["with", "from", "that", "this", "their", "about", "daily", "tablet", "tablets", "times", "once", "twice", "each", "after", "before", "take", "patient"]);

function labelOf(row) {
  for (const f of LABEL_FIELDS) if (typeof row[f] === "string" && row[f].trim()) return row[f];
  return null;
}

function asCitation(c) {
  if (!c || typeof c !== "object") return null;
  const id = c.citation_id ?? c.id ?? (c.document_id ? `${c.document_id}#${c.page ?? c.page_number ?? ""}` : null);
  if (!id || typeof c.quote !== "string") return null;
  const page = c.page ?? c.page_number ?? null;
  return {
    citation_id: String(id),
    document_id: c.document_id ?? null,
    filename: c.filename ?? null,
    document_title: c.document_title ?? c.title ?? null,
    page,
    quote: c.quote,
    verified: Boolean(c.verified),
    url: c.url ?? (c.document_id ? documentUrl(c.document_id, page) : null),
    ...(c.caregiver_log_id ? { caregiver_log_id: c.caregiver_log_id } : {}),
  };
}

/** Walk tool output; collect fact rows (anything with a citations array) and document search hits. */
function walk(value, out, depth = 0) {
  if (depth > 8 || value == null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const v of value) walk(v, out, depth + 1);
    return;
  }
  if (Array.isArray(value.citations)) {
    const cites = value.citations.map(asCitation).filter(Boolean);
    if (cites.length) out.push({ label: labelOf(value), citations: cites });
  } else if (value.citation && typeof value.citation === "object" && typeof value.citation.quote === "string") {
    const c = asCitation(value.citation);
    if (c) out.push({ label: labelOf(value) ?? value.value ?? null, citations: [c] });
  } else if (value.document_id && (value.page != null || value.page_number != null) && typeof (value.excerpt ?? value.text ?? value.snippet ?? value.quote) === "string") {
    // A document search hit without a quoted citation: the passage itself is the source.
    const quote = String(value.quote ?? value.excerpt ?? value.snippet ?? value.text).replace(/\s+/g, " ").trim().slice(0, 240);
    out.push({
      label: null,
      search: true,
      citations: [
        asCitation({
          citation_id: `${value.document_id}#${value.page ?? value.page_number}`,
          document_id: value.document_id,
          filename: value.filename ?? value.original_filename ?? value.citation?.filename ?? null,
          document_title: value.document_title ?? value.title ?? value.citation?.document_title ?? null,
          page: value.page ?? value.page_number,
          quote,
          verified: true,
        }),
      ],
    });
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === "citations" || k === "citation") continue;
    if (v && typeof v === "object") walk(v, out, depth + 1);
  }
}

const tokens = (s) =>
  normalizeText(s)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w));

/**
 * Citations relevant to an answer. Rows whose label is mentioned in the answer are preferred;
 * if none match, every collected citation is returned (capped).
 */
export function collectCitations(toolCalls, answerText = "", { max = 12 } = {}) {
  const rows = [];
  for (const call of toolCalls ?? []) if (call?.ok !== false && call?.data) walk(call.data, rows);
  const answer = normalizeText(answerText);
  const answerTokens = new Set(tokens(answerText));
  const mentioned = rows.filter((r) => {
    if (r.search) return true;
    if (!r.label) return false;
    const l = normalizeText(r.label);
    if (l && answer.includes(l)) return true;
    const t = tokens(r.label);
    return t.length > 0 && t.some((w) => answerTokens.has(w));
  });
  const chosen = mentioned.length ? mentioned : rows;
  // One chip per source page (verified quotes preferred), so the same page is not listed twice.
  const seen = new Map();
  for (const r of chosen)
    for (const c of r.citations) {
      if (!c) continue;
      const key = c.document_id ? `${c.document_id}#${c.page ?? ""}` : c.caregiver_log_id ? `log:${c.caregiver_log_id}` : c.citation_id;
      const prev = seen.get(key);
      if (!prev || (!prev.verified && c.verified)) seen.set(key, c);
    }
  return [...seen.values()].sort((a, b) => Number(b.verified) - Number(a.verified)).slice(0, max);
}

/** Short, human-readable outcome of one tool call. */
export function summarizeCall(call) {
  if (!call) return "";
  if (call.ok === false) return `failed: ${String(call.error?.message ?? call.error?.code ?? "error").slice(0, 140)}`;
  const d = call.data;
  if (d == null) return "done";
  if (typeof d !== "object") return String(d).slice(0, 80);
  if (typeof d.answer === "string" && d.agent) return `${d.agent} agent answered${Array.isArray(d.tool_calls) ? ` (${d.tool_calls.length} tool call${d.tool_calls.length === 1 ? "" : "s"})` : ""}`;
  const parts = [];
  const arrays = Object.entries(d).filter(([, v]) => Array.isArray(v));
  for (const [k, v] of arrays.filter(([, v]) => v.length).slice(0, 3)) parts.push(`${v.length} ${k.replace(/_/g, " ")}`);
  if (!parts.length && arrays.length) parts.push(`0 ${arrays[0][0].replace(/_/g, " ")}`);
  if (parts.length) return parts.join(", ");
  if (d.proposal_id || d.proposal?.id) return "proposal created";
  if (d.log?.id || d.log_id) return `log saved${d.category ? ` (${String(d.category).replace(/_/g, " ")})` : ""}`;
  return "done";
}

/** Tool trace for the UI: top-level calls followed by calls made inside consulted specialists. */
export function buildTrace(toolCalls = [], nested = []) {
  const top = (toolCalls ?? []).map((c) => ({ name: c.name, ok: c.ok !== false, summary: summarizeCall(c) }));
  const inner = (nested ?? []).map((c) => ({ name: `${c.agent ?? "specialist"} › ${c.name}`, ok: c.ok !== false, summary: summarizeCall(c) }));
  return [...top, ...inner].slice(0, 40);
}

function shapeProposal(p, db = null) {
  const validation = parseJson(p.validation_json, null);
  // The scheduling workstream stores per-operation results; reuse their human summaries when present.
  const summary = Array.isArray(validation?.op_results) ? validation.op_results.map((r) => (r?.ok ? r.summary : `Not possible: ${r?.message ?? "invalid change"}`)).filter(Boolean) : [];
  return {
    id: p.id,
    status: p.status,
    reason: p.reason,
    created_by: p.created_by,
    // Who asked for it, with their role on this child (see scheduling/operations.js shapeProposal).
    requested_by: db && p.caregiver_id && p.patient_id ? memberAttribution(db, p.caregiver_id, p.patient_id) : null,
    operations: parseJson(p.operations_json, []),
    validation,
    ...(summary.length ? { summary } : {}),
    created_at: p.created_at,
    decided_at: p.decided_at,
  };
}

/** Pending proposals for this patient created at or after `sinceIso` (i.e. during this turn). */
export function proposalsSince(db, patientId, sinceIso, caregiverId = null) {
  return plainAll(
    db.prepare("SELECT * FROM schedule_proposals WHERE patient_id = ? AND created_at >= ? AND (? IS NULL OR caregiver_id = ?) ORDER BY created_at").all(patientId, sinceIso, caregiverId, caregiverId),
  ).map((p) => shapeProposal(p, db));
}

/** Refresh the stored status of proposals shown in older messages (approved/rejected later). */
export function refreshProposals(db, patientId, proposals) {
  if (!Array.isArray(proposals) || !proposals.length) return proposals ?? [];
  return proposals.map((p) => {
    const row = db.prepare("SELECT * FROM schedule_proposals WHERE id = ? AND patient_id = ?").get(p.id, patientId);
    return row ? shapeProposal(row, db) : { ...p, status: p.status ?? "unknown" };
  });
}

/** Dedupe a citation list to one per source page (verified preferred), capped. */
export function dedupeCitations(list, max = 8) {
  const seen = new Map();
  for (const c of list ?? []) {
    if (!c?.citation_id) continue;
    const key = c.document_id ? `${c.document_id}#${c.page ?? ""}` : c.caregiver_log_id ? `log:${c.caregiver_log_id}` : c.citation_id;
    const prev = seen.get(key);
    if (!prev || (!prev.verified && c.verified)) seen.set(key, c);
  }
  return [...seen.values()].sort((a, b) => Number(b.verified) - Number(a.verified)).slice(0, max);
}
