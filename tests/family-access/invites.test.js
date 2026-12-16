// QR hand-off invites: single use, expiry, revoke, minimal public preview, accept lands on the child.
import { test } from "node:test";
import assert from "node:assert/strict";
import { family, signIn } from "./_family.js";
import { createCaregiver } from "../../server/security/auth.js";

async function newcomer(f, key = "newcomer") {
  const email = `${key}-${Math.random().toString(36).slice(2)}@example.com`;
  const id = createCaregiver(f.db, { email, name: `${key} Person`, password: "newcomer-password-1" });
  return { id, ...(await signIn(f.app, email, "newcomer-password-1")) };
}
const tokenOf = (url) => url.split("/invite/")[1];

test("a parent creates a QR invite: link, SVG code, 12-hour default expiry; only the token's hash is stored", async () => {
  const f = await family();
  const r = await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, { relationship: "Babysitter" });
  assert.equal(r.statusCode, 200, r.body);
  const inv = r.json();
  assert.match(inv.url, /\/invite\/[A-Za-z0-9_-]{30,}$/);
  assert.match(inv.qr_svg, /^<svg[\s\S]*<\/svg>\s*$/);
  assert.equal(inv.role, "babysitter");
  const hours = (new Date(inv.expires_at) - Date.now()) / 3600_000;
  assert.ok(hours > 11.9 && hours <= 12.01, String(hours));
  const row = f.db.prepare("SELECT token_hash, max_uses FROM family_invites WHERE id = ?").get(inv.id);
  assert.notEqual(row.token_hash, tokenOf(inv.url));
  assert.equal(row.max_uses, 1);
  const list = (await f.http("parent", "GET", `/api/children/${f.patientId}/invites`)).json().invites;
  assert.equal(list[0].status, "active");
  assert.equal(list[0].token_hash, undefined);
});

test("the public preview is minimal and needs no sign-in", async () => {
  const f = await family();
  const inv = (await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, { role: "babysitter", access_hours: 6 })).json();
  const r = await f.app.inject({ method: "GET", url: `/api/invites/${tokenOf(inv.url)}` });
  assert.equal(r.statusCode, 200, r.body);
  const p = r.json();
  assert.equal(p.status, "active");
  assert.equal(p.child_first_name, "Timmy");
  assert.equal(p.inviter_first_name, "Michelle");
  assert.equal(p.role_label, "Babysitter");
  assert.equal(p.access_hours, 6);
  assert.deepEqual(Object.keys(p).sort(), ["access_hours", "can", "child_first_name", "expires_at", "inviter_first_name", "relationship", "role", "role_label", "status"].sort());
  // No surname, ids or records: only the role's plain-language abilities mention medical words.
  assert.doesNotMatch(JSON.stringify({ ...p, can: undefined }), /Miller|patient_id|dob|allerg|medication/i);
  assert.equal((await f.app.inject({ method: "GET", url: "/api/invites/not-a-valid-token-0000000000" })).statusCode, 404);
  // Accepting needs a session.
  assert.equal((await f.app.inject({ method: "POST", url: `/api/invites/${tokenOf(inv.url)}/accept`, headers: { "x-requested-with": "caregiver-app" } })).statusCode, 401);
});

test("accepting lands on the child with the invited role and time-limited access; the invite is single use", async () => {
  const f = await family();
  const inv = (await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, { role: "babysitter", relationship: "Babysitter", access_hours: 5 })).json();
  const sam = await newcomer(f, "sam");
  const r = await sam.request("POST", `/api/invites/${tokenOf(inv.url)}/accept`, {});
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().redirect, `/children/${f.patientId}`);
  const me = (await sam.request("GET", "/api/auth/me")).json();
  assert.equal(me.active_patient_id, f.patientId);
  const child = (await sam.request("GET", `/api/children/${f.patientId}`)).json().child;
  assert.equal(child.me.role, "babysitter");
  assert.equal(child.me.relationship, "Babysitter");
  const left = (new Date(child.me.access_expires_at) - Date.now()) / 3600_000;
  assert.ok(left > 4.9 && left <= 5.01);
  assert.ok(child.me.can.includes("Tick off tasks and record doses"));
  // The inviter is recorded.
  assert.equal(f.db.prepare("SELECT invited_by FROM caregiver_patients WHERE caregiver_id = ?").get(sam.id).invited_by, f.caregiverId);
  // Accepting again as the same person changes nothing; a second person is refused.
  assert.equal((await sam.request("POST", `/api/invites/${tokenOf(inv.url)}/accept`, {})).json().already_member, true);
  const lee = await newcomer(f, "lee");
  const again = await lee.request("POST", `/api/invites/${tokenOf(inv.url)}/accept`, {});
  assert.equal(again.statusCode, 410);
  assert.equal(again.json().error.code, "invite_used");
  assert.equal((await lee.request("GET", `/api/children/${f.patientId}`)).statusCode, 404);
  assert.equal((await f.app.inject({ method: "GET", url: `/api/invites/${tokenOf(inv.url)}` })).json().status, "used");
});

test("expired and revoked invites can't be accepted, by anyone", async () => {
  const f = await family();
  const a = (await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, {})).json();
  f.db.prepare("UPDATE family_invites SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), a.id);
  const pat = await newcomer(f, "pat");
  const expired = await pat.request("POST", `/api/invites/${tokenOf(a.url)}/accept`, {});
  assert.equal(expired.statusCode, 410);
  assert.equal(expired.json().error.code, "invite_expired");
  const preview = (await f.app.inject({ method: "GET", url: `/api/invites/${tokenOf(a.url)}` })).json();
  assert.deepEqual(preview, { status: "expired" });

  const b = (await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, { role: "family_caregiver" })).json();
  const rev = await f.http("parent", "POST", `/api/children/${f.patientId}/invites/${b.id}/revoke`, {});
  assert.equal(rev.statusCode, 200, rev.body);
  // Another family's parent (and anyone else) can't use the revoked code.
  const o = f.other();
  const email = f.db.prepare("SELECT email FROM caregivers WHERE id = ?").get(o.caregiverId).email;
  const them = await signIn(f.app, email, "other-password-1");
  const refused = await them.request("POST", `/api/invites/${tokenOf(b.url)}/accept`, {});
  assert.equal(refused.statusCode, 410);
  assert.equal(refused.json().error.code, "invite_revoked");
  assert.equal((await them.request("GET", `/api/children/${f.patientId}`)).statusCode, 404);
  // And can't revoke or list this child's invites either.
  assert.equal((await them.request("POST", `/api/children/${f.patientId}/invites/${a.id}/revoke`, {})).statusCode, 404);
  assert.equal((await them.request("GET", `/api/children/${f.patientId}/invites`)).statusCode, 404);
});

test("when the babysitter's access window ends, their access ends with it", async () => {
  const f = await family();
  const inv = (await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, { access_hours: 1 })).json();
  const sam = await newcomer(f, "sam");
  assert.equal((await sam.request("POST", `/api/invites/${tokenOf(inv.url)}/accept`, {})).statusCode, 200);
  assert.equal((await sam.request("POST", `/api/patients/${f.patientId}/tools/get_schedule`, { start_date: "2030-03-04", end_date: "2030-03-04" })).statusCode, 200);
  f.db.prepare("UPDATE caregiver_patients SET access_expires_at = ? WHERE caregiver_id = ?").run(new Date(Date.now() - 1000).toISOString(), sam.id);
  assert.equal((await sam.request("POST", `/api/patients/${f.patientId}/tools/get_schedule`, { start_date: "2030-03-04", end_date: "2030-03-04" })).statusCode, 404);
  // A new invite brings them back.
  const next = (await f.http("parent", "POST", `/api/children/${f.patientId}/invites`, { access_hours: 2 })).json();
  assert.equal((await sam.request("POST", `/api/invites/${tokenOf(next.url)}/accept`, {})).statusCode, 200);
  assert.equal((await sam.request("POST", `/api/patients/${f.patientId}/tools/get_schedule`, { start_date: "2030-03-04", end_date: "2030-03-04" })).statusCode, 200);
});

test("invite input is validated", async () => {
  const f = await family();
  const post = (body) => f.http("parent", "POST", `/api/children/${f.patientId}/invites`, body);
  assert.equal((await post({ role: "superuser" })).statusCode, 400);
  assert.equal((await post({ expires_in_hours: 1000 })).statusCode, 400);
  assert.equal((await post({ max_uses: 0 })).statusCode, 400);
  assert.equal((await post({ surprise: true })).statusCode, 400);
  assert.equal((await post({ role: "grandparent", max_uses: 3 })).json().role, "family_caregiver");
});
