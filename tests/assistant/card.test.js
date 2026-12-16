// Answer cards: parts taken from records, never a verdict of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCard, evidence, factEvidence, askFrom, sourceOf } from "../../server/assistant/card.js";

const cite = { citation_id: "c1", document_id: "d1", document_title: "All About Me", page: 1, quote: "q", verified: true };

test("evidence carries the document and page, or says it came from the caregiver log", () => {
  assert.deepEqual(sourceOf([cite]), { source: "All About Me, p. 1", citation: cite });
  assert.equal(sourceOf([{ citation_id: "c2", document_id: null }]).source, "Caregiver log");
  assert.equal(sourceOf([]).source, null);
  const e = evidence("  Never leave him alone in the bath.  ", [cite]);
  assert.equal(e.text, "Never leave him alone in the bath.");
  assert.equal(e.source, "All About Me, p. 1");
});

test("today's notes keep who wrote them; the reach note is quoted as written", () => {
  const facts = [
    { kind: "today", from: "Mom", text: "I'm on shift until 7. Text me rather than call.", citations: [cite] },
    { kind: "preference", text: "Likes trains", citations: [cite] },
  ];
  assert.equal(factEvidence(facts)[0].from, "Mom");
  assert.equal(factEvidence(facts)[1].from, null);
  assert.deepEqual(askFrom(facts), { text: "I'm on shift until 7. Text me rather than call.", from: "Mom", source: "All About Me, p. 1" });
  assert.equal(askFrom([facts[1]]), null);
});

test("makeCard drops empty evidence and repeated gaps", () => {
  const card = makeCard({ answer: " Dinner is at 6:00 PM today. ", evidence: [evidence("", []), evidence("Dinner (18:00)", [cite])], gaps: ["TV", "TV", ""] });
  assert.equal(card.answer, "Dinner is at 6:00 PM today.");
  assert.equal(card.evidence.length, 1);
  assert.deepEqual(card.gaps, ["TV"]);
  assert.equal(card.ask, null);
  assert.equal(card.more, null);
});

test("relationships are shortened for buttons", async () => {
  const { shortRelationship } = await import("../../server/assistant/card.js");
  assert.equal(shortRelationship("Neighbor (next door, number 20)"), "Neighbor");
  assert.equal(shortRelationship("Mom"), "Mom");
  assert.equal(shortRelationship(null), null);
});
