// Answer cards: the same answer the text gives, split into labelled parts so a caregiver can see at a
// glance what the answer is, which family notes back it (quoted, with the page they come from), how
// Saathi found them, what the notes don't cover, and how the family asked to be reached.
//
//   card = { answer, evidence: [{ text, from, source, citation }], method, gaps: [], ask, more }
//
// Every part is assembled from records that were already looked up; nothing here adds wording of its
// own beyond the fixed labels. The answer line never says yes or no on the family's behalf.

/** First document citation of a record, as "Title, p. N" plus the citation object for the link. */
export function sourceOf(citations = []) {
  const c = citations.find((x) => x?.document_id) ?? null;
  if (!c) {
    // A note the family typed in the app carries its own label ("Family note from Grandma, today 7:10 AM").
    const note = citations.find((x) => x && !x.document_id);
    return { source: note ? note.source || "Caregiver log" : null, citation: note?.source ? note : null };
  }
  return { source: `${c.document_title || c.filename || "Document"}${c.page ? `, p. ${c.page}` : ""}`, citation: c };
}

/** An evidence line from an approved fact ({ text, from, citations }) or any record with citations. */
export function evidence(text, citations = [], from = null) {
  const { source, citation } = sourceOf(citations);
  return { text: String(text ?? "").trim(), from: from || null, source, citation };
}

// A disputed or unverified record says so on the card too, never shown as settled.
const disputeText = (f) => (f.status === "conflict" ? ` (two records disagree${f.disagree?.length ? `: ${f.disagree.join(" / ")}` : ""}; check with the family)` : f.status === "needs_review" ? " (not verified yet; check with the family)" : "");
export const factEvidence = (facts = []) => facts.map((f) => evidence(`${f.text}${disputeText(f)}`, f.citations ?? [], f.kind === "today" ? f.from : null));

/** Today's "how to reach us" note, quoted as written, or null. */
export function askFrom(facts = []) {
  const f = facts.find((x) => x.kind === "today" && /\b(?:text|call)\b/i.test(x.text));
  if (!f) return null;
  const { source } = sourceOf(f.citations ?? []);
  return { text: f.text, from: f.from ?? null, source };
}

export function makeCard({ answer, evidence: items = [], method = "", gaps = [], ask = null, more = null, guidance = null, draft = null, evidenceLabel = null }) {
  return {
    answer: String(answer ?? "").trim(),
    evidence: items.filter((e) => e && e.text),
    method: String(method ?? "").trim(),
    gaps: [...new Set(gaps.filter(Boolean))],
    ask: ask ?? null,
    more: more ? String(more) : null,
    // General guidance from a published source (never the family's rule), and a text to send.
    guidance: guidance ?? null,
    draft: draft ?? null,
    // "Worth knowing" when the lines are context around the answer, not the answer itself.
    evidence_label: evidenceLabel ?? null,
  };
}

/** "Neighbor (next door, number 20)" -> "Neighbor": the relationship as a button can show it. */
export const shortRelationship = (r) => (r ? String(r).replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim() || null : null);

/** "“tv”, “screen”": words shown as they were matched. */
export const quoted = (words = []) => words.map((w) => `“${w}”`).join(", ");
