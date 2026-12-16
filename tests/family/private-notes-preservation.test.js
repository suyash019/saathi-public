import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sha256, useTempDocumentsDir } from "../documents/doc-helpers.js";
import { visit } from "./_visit.js";

useTempDocumentsDir();
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";

const packet = new URL("../../fixtures/test-cases/family_handover/", import.meta.url);
const original = JSON.parse(readFileSync(new URL("canonical.json", packet), "utf8"));

test("everyday documents add sourced preferences without changing the original Thursday visit", async (t) => {
  const { db, pid, app } = await visit();
  t.after(async () => {
    await app.close();
    db.close();
  });
  const rows = (sql) => db.prepare(sql).all(pid).map((row) => ({ ...row }));
  const docs = rows("SELECT id, original_filename, sha256 FROM documents WHERE patient_id=? AND status='processed'");
  for (const { filename } of original.documents) {
    const expected = sha256(readFileSync(new URL("packet/" + filename, packet)));
    assert.equal(docs.find((d) => d.original_filename === filename)?.sha256, expected, filename);
  }

  assert.ok(docs.some((d) => d.original_filename === "family-fish-allergy.txt"));
  const preferences = new Set(rows("SELECT item FROM preferences WHERE patient_id=? AND record_status='active'").map((p) => p.item));
  for (const { summary } of original.communication) assert.ok(preferences.has(summary), summary);
  for (const { item } of original.food) assert.ok(preferences.has(item), item);

  // Keep dated observations separate from reusable preferences and leave unknown reactions unknown.
  const dated = [original.family_update, original.school_note].flatMap((note) =>
    note.items.map(({ item }) => [note.for_date ?? note.date, note.from, item].join("|")),
  );
  assert.deepEqual(
    rows("SELECT note_date, from_who, item FROM handover_notes WHERE patient_id=? AND record_status='active'")
      .map((n) => [n.note_date, n.from_who, n.item].join("|")).sort(),
    dated.sort(),
  );
  assert.deepEqual(rows("SELECT substance, reaction, severity FROM allergies WHERE patient_id=? AND record_status='active' ORDER BY substance"), [
    { substance: "Fish", reaction: null, severity: null },
    { substance: "Kiwi fruit", reaction: "itchy mouth and lips", severity: "mild" },
  ]);
  const day = original.meta.demo_day;
  const plan = rows("SELECT title, start_at FROM tasks WHERE patient_id=? AND status='scheduled'").filter((r) => r.start_at.startsWith(day));
  assert.deepEqual(plan.filter((r) => r.title.startsWith("Baclofen")).map((r) => r.start_at.slice(11)).sort(), original.medications[0].times);
  assert.ok(plan.some((r) => r.title.includes("Park with Ruth") && r.start_at === day + "T17:00"));
  const grants = rows("SELECT role, relationship, permissions_json FROM caregiver_patients WHERE patient_id=?");
  assert.equal(grants.find((r) => r.relationship === "Mom").role, "parent");
  const grandma = grants.find((r) => r.relationship === "Grandma");
  assert.equal(grandma.role, "family_caregiver");
  assert.deepEqual(JSON.parse(grandma.permissions_json).sort(), [
    "medical.read", "notes.write", "schedule.propose", "schedule.read", "schedule.routine", "tasks.complete",
  ]);

  const extra = docs.filter((d) => d.original_filename.startsWith("everyday-"));
  assert.equal(extra.length, 8);
  assert.equal(docs.length, original.documents.length + 1 + extra.length);
  const linked = db.prepare(`SELECT f.fact_table, c.verified, p.item, c.quote
    FROM source_citations c JOIN fact_sources f ON f.citation_id=c.id
    LEFT JOIN preferences p ON p.id=f.fact_id AND p.patient_id=c.patient_id AND p.record_status='active'
    WHERE c.document_id=? AND c.patient_id=?`);
  for (const doc of extra) {
    const facts = linked.all(doc.id, pid);
    assert.ok(facts.length, doc.original_filename);
    for (const fact of facts) {
      assert.equal(fact.fact_table, "preferences");
      assert.equal(fact.verified, 1);
      assert.equal(fact.item, fact.quote);
    }
  }
});

for (const role of ["mom", "grandma"]) {
  test(role + " sees specific answers and verified passages in general chat", async (t) => {
    const { app, db, ask, send } = await visit(role);
    t.after(async () => { await app.close(); db.close(); });
    const cases = [
      ["Where are the crayons?", /kitchen sideboard/i],
      ["What does Timmy like to draw?", /flowers/i],
      ["What can we do on a rainy day?", /picture bingo/i],
      ["How can I help him settle after school?", /quiet welcome/i],
      ["What is his bedtime routine?", /picture book/i],
      ["How can I help Timmy when plans change?", /picture of what is happening next/i],
      ["What should I pack for a trip to the park?", /sketchpad/i],
      ["Where is the talker charger?", /cable basket/i],
      ["What should I tell Mum at handover?", /anything still to do/i],
      ["Does he like reading?", /picture books/i],
    ];
    for (const [q, expected] of cases) {
      await send("assistant/reset", {});
      const r = await ask(q);
      assert.match([r.brief.lead, ...r.brief.lines].join(" "), expected, q);
      assert.ok(r.citations.some(c => c.verified && c.filename.startsWith("everyday-") && expected.test(c.quote)), q);
      assert.deepEqual(r.proposals, []);
    }
    await send("assistant/reset", {});
    const unknown = await ask("What is his favourite song?");
    assert.match(unknown.answer, /don.t see/i);
    assert.equal(unknown.citations.length, 0);
  });
}

test("the family model receives a matching passage and its selection resolves to the source", async t => {
  const { app, db, ask } = await visit();
  t.after(async () => { await app.close(); db.close(); });
  let selected;
  app.services.runAgent = async (name, args) => {
    const block = args.user.match(/<data_[0-9a-f]+ source="verified_family_notes"[^>]*>\n(.*)\n<\/data_/);
    selected = block && JSON.parse(block[1]).notes.find(n => /kitchen sideboard.*crayons/i.test(n.text));
    return { provider: "stub", toolCalls: [], text: JSON.stringify(selected ? { kind: "facts", ids: [selected.id] } : { kind: "unknown" }) };
  };
  const answer = await ask("Where are the art supplies?");
  assert.ok(selected);
  assert.match(answer.answer, /kitchen sideboard/);
  assert.ok(answer.citations.some(c => c.verified && c.quote === selected.text));
});

test("new play ideas keep the original school observation and its separate source", async t => {
  const { app, db, ask } = await visit();
  t.after(async () => { await app.close(); db.close(); });
  const r = await ask("What does Timmy like to do for fun?");
  const visible = [r.brief.lead, ...r.brief.lines].join(" ");
  assert.match(visible, /draw flowers/i);
  assert.match(visible, /today.*laughed.*music/i);
  assert.ok(r.citations.some(c => c.verified && /draw flowers/i.test(c.quote)));
  assert.ok(r.citations.some(c => c.verified && /laughed.*music/i.test(c.quote)));
});
