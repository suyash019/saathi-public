// Shared fixture for family-access tests: one child (fictional) with a parent (the signed-in test
// caregiver), Grandma (family_caregiver), a sibling (relative, schedule only) and a babysitter.
import { setup, otherCaregiver } from "../helpers.js";
import { createCaregiver } from "../../server/security/auth.js";
import { makeContext, executeTool } from "../../server/tools/registry.js";
import { newId, nowIso } from "../../server/lib/util.js";

export async function family() {
  const t = await setup();
  const { db, app, patientId } = t;
  db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy' WHERE id = ?").run(patientId);
  db.prepare("UPDATE caregiver_patients SET role = 'parent', relationship = 'Mom' WHERE caregiver_id = ? AND patient_id = ?").run(t.caregiverId, patientId);
  db.prepare("UPDATE caregivers SET name = 'Michelle Miller' WHERE id = ?").run(t.caregiverId);

  const people = {};
  const add = async (key, role, relationship, extra = {}) => {
    const email = `${key}-${Math.random().toString(36).slice(2)}@example.com`;
    const id = createCaregiver(db, { email, name: `${key[0].toUpperCase()}${key.slice(1)} Test`, password: `${key}-password-1` });
    db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, relationship, access_expires_at, created_at) VALUES (?,?,?,?,?,?)").run(
      id,
      patientId,
      role,
      relationship,
      extra.access_expires_at ?? null,
      new Date(Date.now() + 1000).toISOString(),
    );
    people[key] = { id, email, ...(await signIn(app, email, `${key}-password-1`)) };
    return people[key];
  };
  await add("grandma", "family_caregiver", "Grandma");
  await add("sibling", "relative", "Brother");
  await add("babysitter", "babysitter", "Babysitter");

  const as = (who) => (who === "parent" ? t.caregiverId : people[who].id);
  const tool = (who, name, input = {}, actor = "caregiver") => executeTool(name, input, makeContext({ db, caregiverId: as(who), patientId, actor, timezone: "America/New_York" }));
  const http = (who, method, url, payload) => (who === "parent" ? t.request(method, url, payload) : people[who].request(method, url, payload));

  /** A minimal stored document row, enough for the route-level permission checks. */
  const document = () => {
    const id = newId();
    db.prepare("INSERT INTO documents(id, patient_id, original_filename, media_type, size_bytes, sha256, storage_path, uploaded_at) VALUES (?,?,?,?,?,?,?,?)").run(
      id,
      patientId,
      "school-note.pdf",
      "application/pdf",
      10,
      "0".repeat(64),
      "documents/none.bin",
      nowIso(),
    );
    return id;
  };
  return { ...t, people, add, as, tool, http, document, other: () => otherCaregiver(db) };
}

export async function signIn(app, email, password) {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password } });
  if (login.statusCode !== 200) throw new Error(`login failed: ${login.body}`);
  const cookie = login.headers["set-cookie"].split(";")[0];
  const request = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers: { cookie, "x-requested-with": "caregiver-app", ...headers } });
  return { cookie, request };
}
