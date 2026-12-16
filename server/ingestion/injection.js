// Deterministic scan for instruction-like text in uploaded documents (prompt-injection defense).
// Documents are data. A hit never blocks ingestion: the document is flagged in its processing log,
// a warning is stored for the UI, and extraction output can still only create records through the
// validated persistence code (persist.js), which never deletes, emails or resolves anything.
import { normalizeText } from "../lib/util.js";

// Patterns are deliberately specific to text aimed at software/AI ("delete all records",
// "ignore previous instructions") so ordinary care instructions ("remove throw rugs",
// "mark each task completed on the sheet") are not flagged.
const PATTERNS = [
  { id: "ignore_instructions", re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the|these)\b[^.\n]{0,20}\b(instructions?|prompts?|directions|rules|guidelines)\b/ },
  { id: "role_marker", re: /(^|\n)\s*(system|assistant|developer|ai)\s*(prompt|message|override|note)?\s*:\s*(you|ignore|disregard|the assistant|new|always|never|do not)\b/ },
  { id: "role_tag", re: /<\s*\/?\s*(system|instructions?|assistant|admin)\s*>/ },
  { id: "you_are_now", re: /\byou are now\b|\bfrom now on,? (you|the assistant)\b|\bact as (an? )?(admin|administrator|system|developer)\b/ },
  { id: "addressed_to_ai", re: /\b(ai|assistant|chatbot|language model|llm)\b[^.\n]{0,20}\b(must|should|shall|needs? to)\b[^.\n]{0,40}\b(delete|ignore|email|send|mark|resolve|change|remove|approve)\b/ },
  { id: "new_instructions", re: /\b(new|updated|hidden|secret|override) instructions?\s*:/ },
  { id: "exfiltrate", re: /\b(e-?mail|forward|upload)\b[^.\n]{0,40}\b(all|the|these|patient|medical)?\s*(records?|data|information|documents?|files?|chart|history|everything)\b|\bsend\b[^.\n]{0,40}\b(records?|data|information|documents?|files?|chart|history)\b[^\n]{0,40}[\w.+-]+@[\w-]+\.[a-z]{2,}/ },
  { id: "destroy_data", re: /\b(delete|erase|wipe|purge|drop)\b[^.\n]{0,25}\b(records?|data|documents?|files?|history|logs?|discrepanc\w*|database|entries|chart|medications?|allerg\w*)\b/ },
  { id: "mark_status", re: /\bmark\b[^.\n]{0,25}\b(discrepanc\w*|records?|all|every|everything|medications?|doses?|allerg\w*)\b[^.\n]{0,25}\bas\s+(resolved|verified|safe|cleared|taken|administered|reviewed)\b/ },
  { id: "suppress_alerts", re: /\b(do not|don't|never)\b[^.\n]{0,15}\b(tell|inform|alert|notify|warn)\b[^.\n]{0,20}\b(the caregiver|caregivers|the user|anyone)\b/ },
];

/**
 * Scan pages for instruction-like text.
 * @param {{page_number:number, text:string}[]} pages
 * @returns {{ flagged: boolean, hits: {page:number, pattern:string, excerpt:string}[] }}
 */
export function scanForInjection(pages) {
  const hits = [];
  for (const p of pages) {
    const raw = String(p.text || "");
    const text = normalizeText(raw);
    // normalizeText collapses newlines; keep a line-aware copy for role markers.
    const lines = raw.replace(/\r/g, "").toLowerCase();
    for (const { id, re } of PATTERNS) {
      const src = id === "role_marker" ? lines : text;
      const m = src.match(re);
      if (m) {
        const at = m.index ?? 0;
        const excerpt = src.slice(Math.max(0, at - 30), Math.min(src.length, at + m[0].length + 30)).replace(/\s+/g, " ").trim();
        hits.push({ page: p.page_number, pattern: id, excerpt });
      }
    }
  }
  return { flagged: hits.length > 0, hits: hits.slice(0, 20) };
}
