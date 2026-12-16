// "For Demonstration Purposes: Use Synthetic Data": an account fills itself with its own copy of the
// synthetic demo child (Timmy Miller) and can reset it. Only the account's own synthetic child is ever
// created or removed; real children and the shared demo family are untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { setup } from "../helpers.js";
import { signIn } from "./_family.js";
import { config } from "../../server/config.js";
import { buildApp } from "../../server/app.js";
import { createCaregiver } from "../../server/security/auth.js";
import { seedTimmy } from "../../server/family/demo-data.js";
import { getVectorStore } from "../../server/vector/store.js";
import { localNow } from "../../server/lib/util.js";

/** A brand-new account with no children, signed in on the given app. */
async function newAccount(db, app, key = "new") {
  const email = `${key}-${Math.random().toString(36).slice(2)}@example.com`;
  const id = createCaregiver(db, { email, name: `${key} Parent`, password: `${key}-password-1` });
  return { id, email, ...(await signIn(app, email, `${key}-password-1`)) };
}

/** Rows that point at this child, in every table with a patient_id column (audit_log is the history and stays). */
function rowsFor(db, patientId) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'").all()) {
    if (name === "audit_log") continue;
    if (!db.prepare(`PRAGMA table_info("${name}")`).all().some((c) => c.name === "patient_id")) continue;
    const n = db.prepare(`SELECT COUNT(*) n FROM "${name}" WHERE patient_id = ?`).get(patientId).n;
    if (n) out[name] = n;
  }
  return out;
}

test("populate gives the account exactly one synthetic child, with documents, facts and today's schedule", async () => {
  const { db, app } = await setup({ patients: 0 });
  const me = await newAccount(db, app);
  assert.deepEqual((await me.request("GET", "/api/patients")).json().patients, []);
  const before = db.prepare("SELECT COUNT(*) n FROM caregivers").get().n;

  const r = await me.request("POST", "/api/demo-data");
  assert.equal(r.statusCode, 200, r.body);
  const { created, patient, counts } = r.json();
  assert.equal(created, true);
  assert.equal(patient.display_name, "Timmy Miller");

  const children = db.prepare("SELECT id, synthetic_owner_id FROM patients WHERE synthetic_owner_id = ?").all(me.id);
  assert.equal(children.length, 1);
  assert.equal(children[0].id, patient.id);
  // The account is the child's only member, as a parent; no other accounts were made for the family.
  const members = db.prepare("SELECT caregiver_id, role FROM caregiver_patients WHERE patient_id = ?").all(patient.id).map((m) => ({ ...m }));
  assert.deepEqual(members, [{ caregiver_id: me.id, role: "parent" }]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM caregivers").get().n, before);

  // Documents processed, facts extracted, and a schedule starting today.
  assert.equal(counts.documents, 4);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM documents WHERE patient_id = ? AND status = 'processed'").get(patient.id).n, 4);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM medications WHERE patient_id = ?").get(patient.id).n >= 1);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM source_citations WHERE patient_id = ?").get(patient.id).n > 0);
  assert.ok(counts.tasks > 0);
  const today = localNow(config.defaultTimezone).date;
  assert.ok(db.prepare("SELECT MIN(start_at) d FROM tasks WHERE patient_id = ?").get(patient.id).d >= today);
  // The rest of the demo family appear only as named contacts from the documents.
  const contacts = db.prepare("SELECT name FROM emergency_contacts WHERE patient_id = ?").all(patient.id).map((c) => c.name);
  assert.ok(contacts.includes("Susan Miller"), contacts.join(", "));

  // The child is open, labelled synthetic in the list, and reported by GET /api/demo-data.
  assert.equal((await me.request("GET", "/api/auth/me")).json().active_patient_id, patient.id);
  const list = (await me.request("GET", "/api/patients")).json().patients;
  assert.equal(list.length, 1);
  assert.equal(list[0].synthetic_demo, true);
  assert.equal(list[0].care_role, "parent");
  const status = (await me.request("GET", "/api/demo-data")).json();
  assert.equal(status.available, true);
  assert.deepEqual(status.children.map((c) => c.id), [patient.id]);
});

test("asking twice (or twice at once) never makes a second synthetic child", async () => {
  const { db, app } = await setup({ patients: 0 });
  const me = await newAccount(db, app);
  const [a, b] = await Promise.all([me.request("POST", "/api/demo-data"), me.request("POST", "/api/demo-data")]);
  assert.equal(a.statusCode, 200, a.body);
  assert.equal(b.statusCode, 200, b.body);
  assert.equal(a.json().patient.id, b.json().patient.id);
  const again = await me.request("POST", "/api/demo-data");
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().created, false);
  assert.equal(again.json().patient.id, a.json().patient.id);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM patients WHERE synthetic_owner_id = ?").get(me.id).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM documents WHERE patient_id = ?").get(a.json().patient.id).n, 4);
  // The database itself allows one synthetic child per account.
  assert.throws(
    () => db.prepare("INSERT INTO patients(id, display_name, synthetic_owner_id, created_at, updated_at) VALUES ('second', 'Timmy Miller', ?, 'now', 'now')").run(me.id),
    /UNIQUE/,
  );
});

test("reset removes the synthetic child and everything in it; the account's real child stays", async () => {
  const { db, app } = await setup({ patients: 0 });
  const me = await newAccount(db, app);
  const real = (await me.request("POST", "/api/patients", { display_name: "Leo Shah" })).json().patient.id;
  const log = await me.request("POST", `/api/patients/${real}/tools/create_caregiver_log`, { text: "Leo slept well." });
  assert.equal(log.statusCode, 200, log.body);
  const realRows = rowsFor(db, real);

  const pid = (await me.request("POST", "/api/demo-data")).json().patient.id;
  // Things a family adds after the demo is loaded: a conversation, an invite, a member, a note.
  const invite = await me.request("POST", `/api/children/${pid}/invites`, { role: "babysitter", relationship: "Babysitter" });
  assert.equal(invite.statusCode, 200, invite.body);
  const helper = createCaregiver(db, { email: `helper-${Date.now()}@example.com`, name: "Helper", password: "helper-password-1" });
  db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'relative', ?)").run(helper, pid, new Date().toISOString());
  db.prepare("INSERT INTO conversations(id, caregiver_id, patient_id, created_at, updated_at) VALUES (?,?,?,?,?)").run("conv-demo", me.id, pid, new Date().toISOString(), new Date().toISOString());
  const docs = db.prepare("SELECT id, storage_path FROM documents WHERE patient_id = ?").all(pid);
  assert.ok(docs.every((d) => existsSync(path.resolve(config.dataDir, d.storage_path))));
  assert.ok(getVectorStore().db.prepare("SELECT COUNT(*) n FROM chunks WHERE patient_id = ?").get(pid).n > 0);
  assert.ok(Object.keys(rowsFor(db, pid)).length > 10);

  const r = await me.request("DELETE", "/api/demo-data");
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { removed: 1 });

  assert.equal(db.prepare("SELECT COUNT(*) n FROM patients WHERE id = ?").get(pid).n, 0);
  assert.deepEqual(rowsFor(db, pid), {});
  assert.equal(db.prepare("SELECT COUNT(*) n FROM conversations WHERE id = 'conv-demo'").get().n, 0);
  assert.equal(getVectorStore().db.prepare("SELECT COUNT(*) n FROM chunks WHERE patient_id = ?").get(pid).n, 0);
  assert.ok(docs.every((d) => !existsSync(path.resolve(config.dataDir, d.storage_path))));
  assert.ok(!existsSync(path.join(config.documentsDir, pid)));
  // The helper's account stays; only their link to the synthetic child went.
  assert.ok(db.prepare("SELECT 1 FROM caregivers WHERE id = ?").get(helper));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM caregiver_patients WHERE caregiver_id = ?").get(helper).n, 0);
  // The reset is recorded.
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE caregiver_id = ? AND action = 'demo_data_reset' AND patient_id = ?").get(me.id, pid));

  // The real child is exactly as it was.
  assert.deepEqual(rowsFor(db, real), realRows);
  const list = (await me.request("GET", "/api/patients")).json().patients;
  assert.deepEqual(list.map((p) => [p.id, p.synthetic_demo]), [[real, false]]);
  // And the account can start the demo again later.
  assert.equal((await me.request("GET", "/api/demo-data")).json().children.length, 0);
  assert.equal((await me.request("POST", "/api/demo-data")).json().created, true);
});

test("after reset a brand-new account is back at the start, with no children", async () => {
  const { db, app } = await setup({ patients: 0 });
  const me = await newAccount(db, app);
  await me.request("POST", "/api/demo-data");
  await me.request("DELETE", "/api/demo-data");
  const list = (await me.request("GET", "/api/patients")).json();
  assert.deepEqual(list.patients, []);
  assert.equal(list.active_patient_id, null);
  // Reset with nothing to reset is harmless.
  assert.deepEqual((await me.request("DELETE", "/api/demo-data")).json(), { removed: 0 });
});

test("one account can neither see nor reset another account's synthetic child", async () => {
  const { db, app } = await setup({ patients: 0 });
  const alice = await newAccount(db, app, "alice");
  const bob = await newAccount(db, app, "bob");
  const pid = (await alice.request("POST", "/api/demo-data")).json().patient.id;

  assert.deepEqual((await bob.request("GET", "/api/patients")).json().patients, []);
  assert.deepEqual((await bob.request("GET", "/api/demo-data")).json().children, []);
  assert.equal((await bob.request("GET", `/api/patients/${pid}`)).statusCode, 404);
  assert.equal((await bob.request("POST", `/api/patients/${pid}/activate`)).statusCode, 404);
  assert.deepEqual((await bob.request("DELETE", "/api/demo-data")).json(), { removed: 0 });
  assert.ok(db.prepare("SELECT 1 FROM patients WHERE id = ?").get(pid));

  // Bob's own copy is a different child, and resetting it leaves Alice's alone.
  const bobs = (await bob.request("POST", "/api/demo-data")).json().patient.id;
  assert.notEqual(bobs, pid);
  assert.deepEqual((await bob.request("DELETE", "/api/demo-data")).json(), { removed: 1 });
  assert.ok(db.prepare("SELECT 1 FROM patients WHERE id = ?").get(pid));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM documents WHERE patient_id = ?").get(pid).n, 4);
});

test("the shared demo family is unaffected, and its logins can't make a copy", async () => {
  const { db, app } = await setup({ patients: 0 });
  // The shared demo family as scripts/seed-demo.js makes it (same code path), Grandma owning Timmy.
  const grandmaId = createCaregiver(db, { email: config.familyDemo.email, name: "Susan Miller", password: "grandma-password-1" });
  const { patientId: shared } = await seedTimmy({ db, ownerId: grandmaId, mode: "fixture", startDate: localNow(config.defaultTimezone).date });
  assert.equal(db.prepare("SELECT synthetic_owner_id FROM patients WHERE id = ?").get(shared).synthetic_owner_id, null);
  const sharedRows = rowsFor(db, shared);

  const me = await newAccount(db, app);
  const mine = (await me.request("POST", "/api/demo-data")).json().patient.id;
  assert.notEqual(mine, shared);
  assert.equal((await me.request("GET", `/api/patients/${shared}`)).statusCode, 404);
  await me.request("DELETE", "/api/demo-data");
  assert.deepEqual(rowsFor(db, shared), sharedRows);

  const grandma = await signIn(app, config.familyDemo.email, "grandma-password-1");
  const refused = await grandma.request("POST", "/api/demo-data");
  assert.equal(refused.statusCode, 403, refused.body);
  assert.equal((await grandma.request("GET", "/api/demo-data")).json().available, false);
  assert.deepEqual((await grandma.request("DELETE", "/api/demo-data")).json(), { removed: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM caregiver_patients WHERE caregiver_id = ?").get(grandmaId).n, 1);
  assert.deepEqual(rowsFor(db, shared), sharedRows);
});

test("signed-out visitors and cross-site requests are refused", async () => {
  const { db, app } = await setup({ patients: 0 });
  for (const method of ["GET", "POST", "DELETE"]) {
    const r = await app.inject({ method, url: "/api/demo-data", headers: { "x-requested-with": "caregiver-app" } });
    assert.equal(r.statusCode, 401, `${method}: ${r.body}`);
  }
  const me = await newAccount(db, app);
  const noHeader = await app.inject({ method: "POST", url: "/api/demo-data", headers: { cookie: me.cookie } });
  assert.equal(noHeader.statusCode, 403);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM patients").get().n, 0);
});

test("filling an account with demo data is rate limited", async () => {
  process.env.SAATHI_RATE_DEMO_DATA_PER_HOUR = "2";
  try {
    const { db } = await setup({ patients: 0 });
    const app = await buildApp({ db, logger: false });
    const me = await newAccount(db, app);
    assert.equal((await me.request("POST", "/api/demo-data")).statusCode, 200);
    assert.equal((await me.request("DELETE", "/api/demo-data")).statusCode, 200);
    assert.equal((await me.request("POST", "/api/demo-data")).statusCode, 200);
    assert.equal((await me.request("DELETE", "/api/demo-data")).statusCode, 200);
    const third = await me.request("POST", "/api/demo-data");
    assert.equal(third.statusCode, 429, third.body);
    assert.ok(third.headers["retry-after"]);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM patients").get().n, 0);
  } finally {
    delete process.env.SAATHI_RATE_DEMO_DATA_PER_HOUR;
  }
});
