// Profile questions ("what's his diagnosis?", "who is his doctor?", "who is in his care circle?") get
// profile evidence rows: the diagnosis and prescriber only for members who may read medical details,
// the care team from the records, and the family by name and relationship, never emails or phones.
// A stub model (no paid calls). Fictional family packet. Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");
const { familyIndex } = await import("../../server/assistant/family-grounding.js");

function notesOf(user) {
  const m = user.match(/<data_[0-9a-f]+ source="verified_family_notes"[^>]*>\n(.*)\n<\/data_/);
  return m ? JSON.parse(m[1]).notes : null;
}

// The stub picks the profile row whose text matches `pick`, else answers unknown.
function stubModel(t, pick) {
  const calls = [];
  t.app.services.runAgent = async (name, args) => {
    calls.push({ name, user: args.user });
    const row = (notesOf(args.user) ?? []).find((n) => n.kind === "profile" && pick.test(n.text));
    return { text: JSON.stringify(row ? { kind: "facts", ids: [row.id] } : { kind: "unknown" }), toolCalls: [], provider: "api", model: "stub", usage: {} };
  };
  return calls;
}
const ask = async (t, text) => {
  await t.request("POST", `/api/patients/${t.patientId}/assistant/reset`, {});
  return t.ask(text);
};
const addMember = (t, { name, email, role, relationship }) => {
  const id = `cg-${name.replace(/\W/g, "").toLowerCase()}`;
  const now = new Date().toISOString();
  t.db.prepare("INSERT INTO caregivers (id, email, name, password_hash, phone, created_at) VALUES (?, ?, ?, 'x', '617-555-0199', ?)").run(id, email, name, now);
  t.db
    .prepare("INSERT INTO caregiver_patients (caregiver_id, patient_id, role, relationship, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, t.patientId, role, relationship, now);
};

test("a grandma asking for the diagnosis gets the cited diagnosis row", async () => {
  const t = await timmy({ role: "family_caregiver" });
  for (const q of ["What's his diagnosis?", "Can you explain spastic diplegia in simple words?"]) {
    const calls = stubModel(t, /^Diagnosis:/);
    const r = await ask(t, q);
    assert.equal(calls[0]?.name, "family", q);
    const notes = notesOf(calls[0].user);
    const dx = notes.find((n) => n.kind === "profile" && /^Diagnosis:/.test(n.text));
    assert.ok(dx, `${q}: ${JSON.stringify(notes)}`);
    assert.match(dx.text, /Cerebral palsy \(spastic diplegia\)/);
    assert.ok(dx.source, "diagnosis row carries its document source");
    assert.match(r.answer, /Cerebral palsy \(spastic diplegia\)/, q);
    assert.ok(r.citations.some((c) => c.document_id && c.verified), q);
  }
});

test("the doctor and care team questions get provider rows with citations", async () => {
  const t = await timmy({ role: "family_caregiver" });
  const calls = stubModel(t, /Hana Okoro, Pediatrician/);
  const r = await ask(t, "Who is Timmy's doctor?");
  assert.match(r.answer, /Dr\. Hana Okoro/);
  assert.ok(r.citations.some((c) => c.document_id && c.verified));
  const notes = notesOf(calls[0].user);
  assert.ok(notes.some((n) => n.kind === "profile" && /Lena Ortiz/.test(n.text)));
  assert.ok(notes.some((n) => n.kind === "profile" && /Prescriber: Dr\. Hana Okoro/.test(n.text)));
});

test("a relative without medical access gets no diagnosis or prescriber row", async () => {
  const t = await timmy({ role: "relative" });
  // Evidence for a profile question, built for the relative's own access.
  const index = familyIndex({
    db: t.db, patientId: t.patientId, caregiverId: t.caregiverId, now: { date: "2026-12-03", time: "16:05" },
    name: "Timmy", text: "What's his diagnosis? Who is his doctor?", frame: { slots: {} },
  });
  const profile = index.rows.filter((r) => r.kind === "profile");
  assert.ok(profile.some((r) => /Care team: Dr\. Hana Okoro/.test(r.text)), JSON.stringify(profile));
  assert.ok(!profile.some((r) => /Diagnosis|Prescriber|Baclofen|Cerebral palsy/i.test(r.text)), JSON.stringify(profile));
  for (const q of ["What's his diagnosis?", "Who is Timmy's doctor?"]) {
    const calls = stubModel(t, /^Diagnosis:/);
    const r = await ask(t, q);
    const notes = calls[0] ? notesOf(calls[0].user) ?? [] : [];
    assert.ok(!notes.some((n) => /Diagnosis|Prescriber|Baclofen/i.test(n.text)), JSON.stringify(notes));
    assert.doesNotMatch(r.answer, /Cerebral palsy|spastic|Baclofen/i, q);
  }
});

test("care circle rows name members by relationship with no emails or phone numbers", async () => {
  const t = await timmy({ role: "family_caregiver" });
  addMember(t, { name: "Ben Miller", email: "ben@example.com", role: "relative", relationship: "Brother" });
  const calls = stubModel(t, /^Care circle/);
  const r = await ask(t, "Who is in Timmy's care circle?");
  const profile = notesOf(calls[0].user).filter((n) => n.kind === "profile");
  assert.ok(profile.length);
  const circle = profile.find((n) => /^Care circle/.test(n.text));
  assert.match(circle.text, /Ben Miller \(Brother\)/);
  assert.equal(circle.source, "family members");
  assert.ok(profile.some((n) => /Susan Miller \(Grandmother\)/.test(n.text)));
  for (const n of profile) {
    assert.doesNotMatch(n.text, /@|example\.com/, n.text);
    assert.doesNotMatch(n.text, /\d{3}[-. ]\d{4}/, n.text);
  }
  assert.match(r.answer, /Ben Miller \(Brother\)/);
  assert.doesNotMatch(r.answer, /@|\d{3}-\d{4}/);
});

test("ordinary and device questions get no profile rows", async () => {
  const t = await timmy({ role: "family_caregiver" });
  for (const q of ["He keeps asking for his iPad, what do I say?", "What's for dinner tonight?"]) {
    const calls = stubModel(t, /./);
    await ask(t, q);
    if (!calls[0]) continue;
    assert.ok(!(notesOf(calls[0].user) ?? []).some((n) => n.kind === "profile"), q);
  }
});
