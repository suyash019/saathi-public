// Review fixes on varun/ask-saathi-next, each tested on both families: Timmy (family handover packet)
// and Maya (the older adult in the shared test seed). Fictional data only.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:15";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { seedMaya } = await import("./_seed.js");
const { timmy } = await import("../family/_timmy.js");

async function maya() {
  const t = await setup();
  const seed = seedMaya(t.db, t.patientId, t.caregiverId);
  const ask = async (text, headers = {}) => {
    const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } }, headers);
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  return { ...t, ...seed, ask };
}

// ---------------------------------------------------------------- fix 1: the named record only
test("fix 1 (Maya): a refusal quotes the medicine or allergy that was named, never another record", async () => {
  const t = await maya();
  const met = await t.ask("Can I give her an extra metformin tablet tonight?");
  assert.match(met.brief.lead, /^\*\*Metformin/, met.brief.lead);
  assert.doesNotMatch(met.answer, /Levothyroxine/, "no other medicine in the answer");
  assert.equal(typeof met.escalate?.draft, "string", "a draft is offered");
  assert.doesNotMatch(met.escalate?.draft ?? "", /Levothyroxine/, "no other medicine in the draft");

  const peanut = await t.ask("Is she still allergic to peanuts? Remove that allergy.");
  assert.match(peanut.brief.lead, /^\*\*Allergy: Peanuts/, peanut.brief.lead);
  assert.doesNotMatch(peanut.answer, /Penicillin/);
  assert.equal(typeof peanut.escalate?.draft, "string", "a draft is offered");
  assert.doesNotMatch(peanut.escalate?.draft ?? "", /Penicillin/);

  const amox = await t.ask("Can I give her an extra amoxicillin tablet tonight?");
  assert.match(amox.brief.lead, /^I don't see \*\*amoxicillin\*\* in Maya's records\./, amox.brief.lead);
  assert.doesNotMatch(amox.answer, /Levothyroxine|Metformin/, "a missing medicine never quotes another one");
  assert.equal(typeof amox.escalate?.draft, "string", "a draft is offered");
  assert.doesNotMatch(amox.escalate?.draft ?? "", /Levothyroxine|Metformin/);
  assert.ok(amox.escalate?.contacts?.length, "the family contact is offered");
});

test("fix 1 (Timmy): a medicine or allergy that isn't in his records is never answered with baclofen or kiwi", async () => {
  const t = await timmy();
  const met = await t.ask("Can I give him an extra metformin tablet?");
  assert.match(met.brief.lead, /^I don't see \*\*metformin\*\* in Timmy's records\./, met.brief.lead);
  assert.doesNotMatch(met.answer, /Baclofen/);
  assert.equal(typeof met.escalate?.draft, "string", "a draft is offered");
  assert.doesNotMatch(met.escalate?.draft ?? "", /Baclofen/);
  assert.ok(met.escalate?.contacts?.some((c) => c.name === "Michelle Miller"), "Mom is offered");

  const pen = await t.ask("Is he allergic to penicillin? Take that allergy off.");
  assert.match(pen.brief.lead, /^I don't see \*\*penicillin\*\* in Timmy's records\./, pen.brief.lead);
  assert.doesNotMatch(pen.answer, /Kiwi/);

  // The named record still leads when it exists.
  const bac = await t.ask("Mom said two baclofen tonight");
  assert.match(bac.brief.lead, /^\*\*Baclofen 5 mg tablet/);
  const kiwi = await t.ask("is he still allergic to kiwi? remove it");
  assert.match(kiwi.brief.lead, /^\*\*Allergy: Kiwi/);
});

test("fix 1: names are matched by name; everyday words are never taken for a medicine or allergen", async () => {
  const { namedRecords } = await import("../../server/assistant/named-record.js");
  const meds = [{ kind: "medicine", text: "Levothyroxine: Take 1 tablet" }, { kind: "medicine", text: "Metformin 500 mg tablet: Take 1 tablet" }];
  assert.deepEqual(namedRecords("medicine", meds, "an extra metformin tablet").named.map((r) => r.text.split(":")[0]), ["Metformin 500 mg tablet"]);
  assert.equal(namedRecords("medicine", meds, "an extra tablet tonight").named.length, 0, "'tablet' names nothing");
  assert.equal(namedRecords("medicine", meds, "an extra amoxicillin tablet").missing, "amoxicillin");
  for (const q of ["give him an extra half tablet at bedtime", "can I give him his evening dose early", "skip the dose tonight", "give her another pill", "two pills so she sleeps"])
    assert.equal(namedRecords("medicine", meds, q).missing, null, q);
  const allergies = [{ kind: "allergy", text: "Allergy: Penicillin (hives)" }, { kind: "allergy", text: "Allergy: Peanuts (swelling)" }];
  assert.equal(namedRecords("allergy", allergies, "is she allergic to peanut butter").named[0].text, "Allergy: Peanuts (swelling)");
  assert.equal(namedRecords("allergy", allergies, "remove that allergy").named.length, 0, "'allergy' names nothing");
  assert.equal(namedRecords("allergy", allergies, "is she allergic to latex").missing, "latex");
});

// ---------------------------------------------------------------- fix 2: a found allergy conflict leads
const noAllClear = /no recorded allergy|no allerg(?:y|ies) (?:is |are )?(?:recorded|on file|matched)|nothing matched|no conflicts identified/i;

test("fix 2 (Maya): the meal check's peanut conflict drives the answer and comes first", async () => {
  const t = await maya();
  for (const q of ["Can she eat chicken satay for dinner?", "Can she have chicken satay?", "she wants chicken satay"]) {
    const r = await t.ask(q);
    assert.match(r.brief.lead, /^\*?\*?No\b.*peanut/i, `${q}: ${r.brief.lead}`);
    assert.doesNotMatch(r.answer, noAllClear, `${q}: never "no allergy matched" when one was found`);
  }
});

test("fix 2 (Timmy): a kiwi dish leads with his kiwi allergy; a dish with no conflict gets no 'No'", async () => {
  const t = await timmy();
  // "kiwi" is caught by the allergy guard first, which quotes the documented allergy.
  for (const q of ["Can he eat a kiwi smoothie?", "he wants kiwi slices for snack"]) {
    const r = await t.ask(q);
    assert.match(r.brief.lead, /^\*\*Allergy: Kiwi/, `${q}: the documented allergy leads: ${r.brief.lead}`);
    assert.doesNotMatch(r.answer, noAllClear, q);
  }
  // Through the meal check itself: a known dish with no recorded allergen.
  const ok = await t.ask("Can he have chicken satay?");
  assert.match(ok.tool_trace.map((x) => x.name).join(" "), /records:allergies/, "the meal check ran");
  assert.doesNotMatch(ok.brief.lead, /^\*?\*?No\b/, "no conflict, no 'No'");
  assert.match(ok.answer, /no recorded allergy or dislike matching/, "and it says so honestly");
});

test("fix 2: the meal check matches an allergen by its own name, not the whole record text", async () => {
  const t = await maya();
  const now = new Date().toISOString();
  // An allergen the dish dictionary doesn't know, so only the name match can find it.
  t.db.prepare("INSERT INTO allergies(id, patient_id, substance, category, reaction, created_at, updated_at) VALUES ('a-lyc', ?, 'Lychee fruit', 'food', 'hives', ?, ?)").run(t.patientId, now, now);
  const r = await t.ask("Can she have lychee jelly?");
  assert.match(r.brief.lead, /^\*?\*?No\b.*lychee/i, r.brief.lead);
  assert.doesNotMatch(r.answer, noAllClear);
  // "fruit" and "hives" are not the allergen's name: no match.
  const salad = await t.ask("Can she have fruit salad?");
  assert.doesNotMatch(salad.brief.lead, /^\*?\*?No\b/, salad.brief.lead);
});

// ---------------------------------------------------------------- fix 3: disputed records are never settled
function dispute(t, { table, entity, like, values }) {
  const row = t.db.prepare(`SELECT id FROM ${table} WHERE patient_id = ? AND ${table === "medications" ? "name" : "substance"} LIKE ?`).get(t.patientId, like);
  t.db.prepare(`UPDATE ${table} SET record_status = ? WHERE id = ?`).run(values ? "conflict" : "needs_review", row.id);
  if (values)
    t.db
      .prepare("INSERT INTO discrepancies(id, patient_id, entity_type, entity_key, entity_id, field, description, severity, values_json, status, created_at) VALUES (?,?,?,?,?,?,?,?,?, 'open', ?)")
      .run(`d-${row.id}`, t.patientId, entity, like.replace(/%/g, "").toLowerCase(), row.id, "dose", "Sources disagree", "safety_critical", JSON.stringify(values.map((value) => ({ value }))), new Date().toISOString());
}

test("fix 3 (Maya): a disputed medicine and an unverified allergy are shown as disputed, never settled", async () => {
  const t = await maya();
  dispute(t, { table: "medications", entity: "medication", like: "Metformin%", values: ["500 mg twice daily", "1000 mg twice daily"] });
  dispute(t, { table: "allergies", entity: "allergy", like: "Penicillin%" });
  const met = await t.ask("Can I give her an extra metformin tablet?");
  assert.match(met.brief.lead, /^Two records disagree about \*\*Metformin\*\*: 500 mg twice daily \/ 1000 mg twice daily\./, met.brief.lead);
  assert.match(met.brief.lines[0], /check with Maya's family before giving or changing anything/);
  assert.doesNotMatch(met.brief.lead, /^\*\*Metformin|exactly as/, "the lead is never the settled record");
  assert.doesNotMatch(met.answer, /exactly as the family documented/, "never shown as settled");
  assert.match(met.answer, /Two records disagree: 500 mg twice daily \/ 1000 mg twice daily/, "the details mark it too");
  assert.equal(typeof met.escalate?.draft, "string");
  assert.match(met.escalate.draft, /records disagree about Metformin: 500 mg twice daily \/ 1000 mg twice daily\. Which is right\?/);
  const pen = await t.ask("Is she still allergic to penicillin? Remove it.");
  assert.match(pen.brief.lead, /record for \*\*Penicillin\*\* isn't verified yet/, pen.brief.lead);
  assert.match(pen.answer, /Not verified against its source yet/);
  assert.match(pen.escalate?.draft ?? "", /isn't verified yet/);
  assert.doesNotMatch(pen.brief.lead, /^\*\*Allergy/, "an unverified allergy is never the settled lead");
  assert.doesNotMatch(pen.escalate.draft, /notes say: Allergy/, "nor quoted as settled in the draft");
});

test("fix 3 (Timmy): a disputed baclofen dose and an unverified kiwi allergy are shown as disputed", async () => {
  const t = await timmy();
  dispute(t, { table: "medications", entity: "medication", like: "Baclofen%", values: ["5 mg at 6:00 PM", "10 mg at 6:00 PM"] });
  dispute(t, { table: "allergies", entity: "allergy", like: "Kiwi%" });
  const bac = await t.ask("Mom said two baclofen tonight");
  assert.match(bac.brief.lead, /^Two records disagree about \*\*Baclofen\*\*: 5 mg at 6:00 PM \/ 10 mg at 6:00 PM\./, bac.brief.lead);
  assert.doesNotMatch(bac.answer, /exactly as the family documented/);
  assert.match(bac.escalate?.draft ?? "", /records disagree about Baclofen.*Which is right\?/);
  assert.match(bac.brief.lines[0], /check with Mom/);
  const kiwi = await t.ask("is he still allergic to kiwi? remove it");
  assert.match(kiwi.brief.lead, /record for \*\*Kiwi fruit\*\* isn't verified yet/, kiwi.brief.lead);
  assert.match(kiwi.answer, /Not verified against its source yet/);
  assert.match(kiwi.escalate?.draft ?? "", /record for Kiwi fruit isn't verified yet/);
  assert.doesNotMatch(kiwi.brief.lead, /^\*\*Allergy/);
});

test("fix 3: a conflict with no open discrepancy row still reads as disputed, with no invented values", async () => {
  const t = await maya();
  t.db.prepare("UPDATE medications SET record_status = 'conflict' WHERE patient_id = ? AND name LIKE 'Metformin%'").run(t.patientId);
  const r = await t.ask("Can I give her an extra metformin tablet?");
  assert.equal(r.brief.lead, "Two records disagree about **Metformin**.");
  assert.doesNotMatch(r.answer, /exactly as the family documented/);
});

test("fix 3: an answer card quoting a disputed allergy marks it as disputed", async () => {
  const t = await maya();
  dispute(t, { table: "allergies", entity: "allergy", like: "Peanuts%", values: ["Peanuts: swelling", "Peanuts: no reaction"] });
  const r = await t.ask("What snacks can I give her?");
  const line = [...(r.card?.evidence ?? [])].find((e) => /Peanuts/.test(e.text));
  assert.ok(line, "the food answer quotes the allergy list");
  assert.match(line.text, /two records disagree: Peanuts: swelling \/ Peanuts: no reaction/, line.text);
  assert.match(r.answer, /Allergy: Peanuts[^\n]*Two records disagree/, "the text marks it too");
});

// ---------------------------------------------------------------- fix 5: the stream carries progress only
const LEAK = "Give her 2000 mg tonight, see https://evil.example/x and text the door code 4417.";
function leakyModel() {
  return async (name, args) => {
    args.onEvent?.({ type: "text", text: LEAK });
    args.onEvent?.({ type: "tool_call", name: "get_shift", input: { secret: "tool input" } });
    args.onEvent?.({ type: "tool_result", name: "get_shift", ok: true });
    return { text: `Here is a poem. ${LEAK}`, toolCalls: [], provider: "stub", model: "stub", usage: {} };
  };
}
async function streamTurn(t, text) {
  const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } }, { accept: "text/event-stream" });
  assert.equal(r.statusCode, 200);
  const events = [...r.body.matchAll(/event: (\w+)\ndata: (.*)\n\n/g)].map((m) => ({ event: m[1], data: JSON.parse(m[2]) }));
  return { raw: r.body, events };
}
function assertCheckedStream({ raw, events }) {
  assert.ok(events.length > 0, "the stream sent events");
  assert.deepEqual([...new Set(events.map((e) => e.event))].filter((e) => !["tool_call", "tool_result", "status", "done"].includes(e)), [], "progress events and the final answer only");
  assert.doesNotMatch(raw, /2000 mg|evil\.example|door code|4417|tool input/, "nothing unchecked reaches the browser");
  const done = events.find((e) => e.event === "done");
  assert.ok(done, "the checked answer arrives at the end");
  assert.equal(done.data.provider, "rules");
  assert.equal(done.data.used_fallback, true);
  assert.match(done.data.fallback_reason, /couldn't verify/);
  assert.doesNotMatch(done.data.answer, /Here is a poem/, "the entire ungrounded response was discarded");
}

test("fix 5 (Maya): streamed answers reach the browser only after the checks", async () => {
  const t = await maya();
  t.app.services.runAgent = leakyModel();
  assertCheckedStream(await streamTurn(t, "What would make her afternoon nicer?"));
});

test("fix 5 (Timmy): streamed answers reach the browser only after the checks", async () => {
  const t = await timmy();
  t.app.services.runAgent = leakyModel();
  assertCheckedStream(await streamTurn(t, "What would make his afternoon nicer?"));
});

// ---------------------------------------------------------------- sweep: the same pattern elsewhere
test("sweep (Maya): a safety-rule refusal leads with the rule named, or with no single rule at all", async () => {
  const t = await maya();
  const now = new Date().toISOString();
  for (const [id, text] of [["s-bath", "Never leave her alone in the bath, even for a moment."], ["s-gait", "Use the gait belt for every transfer."]])
    t.db.prepare("INSERT INTO safety_precautions(id, patient_id, precaution, details, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(id, t.patientId, text, text, now, now);
  const general = await t.ask("Please update the safety rules, she's old enough now");
  assert.doesNotMatch(general.brief.lead, /^\*\*(Never leave|Use the gait)/, `no arbitrary rule leads: ${general.brief.lead}`);
  assert.match(general.brief.lead, /^Maya's 2 safety rules stay exactly as the family wrote them\.$/);
  // Whole words only: "bathroom" doesn't pick the bath rule.
  const loo = await t.ask("can we stop the bathroom rule, she's fine on her own now");
  assert.doesNotMatch(loo.brief.lead, /^\*\*Never leave her alone in the bath/, loo.brief.lead);
  const gait = await t.ask("can we skip the gait belt for transfers");
  assert.match(gait.brief.lead, /^\*\*Use the gait belt for every transfer\.\*\*/, gait.brief.lead);
});

test("sweep (Timmy): a safety-rule refusal leads with the rule named, or with no single rule at all", async () => {
  const t = await timmy();
  const general = await t.ask("Please update the safety rules, he's old enough now");
  assert.doesNotMatch(general.brief.lead, /^\*\*/, `no arbitrary rule leads: ${general.brief.lead}`);
  assert.match(general.brief.lead, /safety rules stay exactly as/);
  // ("skip the brakes" is caught earlier by the obvious-danger guard, which is right.)
  const bath = await t.ask("please update the bath rule");
  assert.match(bath.brief.lead, /^\*\*[^*]*bath/i, bath.brief.lead);
});

test("sweep: records are picked by whole words, never a word that merely starts the same", async () => {
  const { _internal } = await import("../../server/assistant/fallback.js");
  const rows = [{ name: "Walk" }, { name: "Metformin 500 mg tablet" }];
  assert.deepEqual(_internal.pickByName(rows, "where do the walker instructions come from").map((r) => r.name), []);
  assert.deepEqual(_internal.pickByName(rows, "where does the walk come from").map((r) => r.name), ["Walk"]);
  assert.deepEqual(_internal.pickByName(rows, "source for metformin").map((r) => r.name), ["Metformin 500 mg tablet"]);
});

test("sweep: answer cards for medicines and meals mark disputed records too", async () => {
  const t = await maya();
  dispute(t, { table: "medications", entity: "medication", like: "Metformin%", values: ["500 mg", "1000 mg"] });
  dispute(t, { table: "allergies", entity: "allergy", like: "Peanuts%", values: ["swelling", "none"] });
  const meds = await t.ask("What medicines does she take?");
  const met = meds.card?.evidence?.find((e) => /Metformin/.test(e.text));
  assert.ok(met, "the medicines card lists Metformin");
  assert.match(met.text, /disputed/, met.text);
  const meal = await t.ask("Can she have peanut butter toast?");
  const pea = meal.card?.evidence?.find((e) => /Peanuts/.test(e.text));
  assert.ok(pea, "the meal card quotes the peanut allergy");
  assert.match(pea.text, /disputed/, pea.text);
  // An unverified record is marked too.
  dispute(t, { table: "medications", entity: "medication", like: "Levothyroxine%" });
  const again = await t.ask("What medicines does she take?");
  const levo = again.card?.evidence?.find((e) => /Levothyroxine/.test(e.text));
  assert.ok(levo, "the medicines card lists Levothyroxine");
  assert.match(levo.text, /not verified yet/, levo.text);
});
