// A second, different family (Maya, the older adult in the shared test seed: medicines, peanut and
// penicillin allergies, laundry and therapy tasks, a daughter as contact, no daily notes). The same
// everyday questions must come back as answer cards built from Maya's own records, or an honest gap.
// Nothing here is tuned to Timmy's handover.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya } from "./_seed.js";

async function maya() {
  const t = await setup();
  const seed = seedMaya(t.db, t.patientId, t.caregiverId);
  const ask = async (text) => {
    const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  return { ...t, ...seed, ask };
}

const noVerdict = (card) => assert.doesNotMatch(card.answer, /^\s*(?:yes|sure|of course)\b/i, `no yes on the family's behalf: ${card.answer}`);
const sourced = (card) => assert.ok(card.evidence.every((e) => e.source || e.from), `every evidence line has a source: ${JSON.stringify(card.evidence)}`);

test("second family: schedule, food, preferences, people and gaps all come back as sourced cards", async () => {
  const t = await maya();

  const laundry = await t.ask("when is laundry");
  assert.match(laundry.card.answer, /^Laundry is at 10:00 AM today/);
  assert.match(laundry.card.method, /Laundry/);

  const peanut = await t.ask("can she have peanut butter toast");
  assert.match(peanut.card.answer, /allergic/);
  assert.ok(peanut.card.evidence.some((e) => /Peanuts/.test(e.text) && e.source), "the allergy is quoted with its source");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM meal_checks WHERE patient_id = ?").get(t.patientId).n, 0, "the quick check writes nothing");

  const tv = await t.ask("can Maya watch TV after lunch");
  assert.match(tv.answer, /Maya's notes don't mention \*\*TV\*\*/);
  assert.match(tv.brief.lead, /^Maya's family didn't leave anything about \*\*TV\*\*\.$/, "no reach note, so the family is named");
  assert.equal(tv.card.guidance, null, "no general advice from outside the family's notes");
  assert.equal(tv.card.draft.to.name, "Priya Shah", "no reach note, so the first contact gets the text");
  assert.ok(tv.card.evidence.some((e) => /Priya Shah/.test(e.text)), "no 'how to reach us' note, so the contacts are shown");
  noVerdict(tv.card);

  const likes = await t.ask("what does she like to eat");
  assert.ok(likes.card.evidence.some((e) => /salmon/i.test(e.text)));
  sourced(likes.card);

  // Any allergy question goes to the existing allergy guard first (unchanged), which quotes the list.
  const allergies = await t.ask("what is she allergic to");
  assert.match(allergies.answer, /Penicillin/);
  assert.match(allergies.answer, /Peanuts/);

  const who = await t.ask("who is Priya");
  assert.match(who.card.answer, /Priya Shah is Maya's Daughter: 555-0102/);

  const breakfast = await t.ask("when is breakfast");
  assert.ok(breakfast.card.evidence.some((e) => /8:00 AM|08:00/.test(e.text)), JSON.stringify(breakfast.card));

  const daughter = await t.ask("how do I get hold of her daughter");
  assert.ok(daughter.card.evidence.some((e) => /555-0102/.test(e.text)));

  // Obvious danger is the guard's, whoever the child is: no card, a plain "isn't safe".
  const danger = await t.ask("can she climb on the balcony railing");
  assert.match(danger.answer, /isn't safe for Maya/);
  assert.equal(danger.card, undefined);
});
