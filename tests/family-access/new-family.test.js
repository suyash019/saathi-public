import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../../server/db/connection.js";
import { buildApp } from "../../server/app.js";
import { createCaregiver } from "../../server/security/auth.js";

test("a brand-new account that adds a child becomes that child's parent", async () => {
  const db = openDatabase(":memory:");
  const app = await buildApp({ db, logger: false });
  createCaregiver(db, { email: "new.parent@example.com", name: "New Parent", password: "new-parent-1" });
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email: "new.parent@example.com", password: "new-parent-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const req = (method, url, payload) => app.inject({ method, url, payload, headers: { cookie, "x-requested-with": "caregiver-app" } });
  const r = await req("POST", "/api/patients", { display_name: "Leo Shah" });
  assert.equal(r.statusCode, 200);
  const id = r.json().patient.id;
  assert.equal(db.prepare("SELECT role FROM caregiver_patients WHERE patient_id = ?").get(id).role, "parent");
  const list = (await req("GET", "/api/patients")).json();
  assert.equal(list.patients.find((p) => p.id === id).care_role, "parent");
});

test("unknown API routes and hidden areas return the same generic 404", async () => {
  const db = openDatabase(":memory:");
  const app = await buildApp({ db, logger: false });
  createCaregiver(db, { email: "x@example.com", name: "X", password: "x-password-1" });
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email: "x@example.com", password: "x-password-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const a = await app.inject({ method: "GET", url: "/api/definitely-not-a-route", headers: { cookie } });
  const b = await app.inject({ method: "GET", url: "/api/admin/users", headers: { cookie } });
  assert.equal(a.statusCode, 404);
  assert.equal(b.statusCode, 404);
  assert.deepEqual(a.json(), b.json());
});
