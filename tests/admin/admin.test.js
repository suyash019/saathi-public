// App admin: who is an admin, the 404 wall for everyone else, disabling accounts, membership edits with
// last-parent protection, invites, audit trail, and that admin is not a medical role. Synthetic data only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { ADMIN_EMAIL, world, restoreConfig, setAdminEmails } from "./_admin.js";
import { config, parseEmailList } from "../../server/config.js";

after(restoreConfig);

const ADMIN_ROUTES = [
  ["GET", "/api/admin/users"],
  ["GET", "/api/admin/users?q=a"],
  ["POST", "/api/admin/users/some-id/disable", { reason: "testing" }],
  ["POST", "/api/admin/users/some-id/enable", {}],
  ["PATCH", "/api/admin/memberships/a/b", { role: "relative" }],
  ["DELETE", "/api/admin/memberships/a/b"],
  ["GET", "/api/admin/invites"],
  ["POST", "/api/admin/invites/some-id/revoke", {}],
  ["GET", "/api/admin/audit"],
  ["GET", "/api/admin/does-not-exist"],
];

async function assertNoAdmin(req, label) {
  const me = await req("GET", "/api/auth/me");
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().is_admin, false, `${label}: is_admin`);
  const unknown = await req("GET", "/api/definitely-not-a-route");
  for (const [m, url, body] of ADMIN_ROUTES) {
    const r = await req(m, url, body);
    assert.equal(r.statusCode, 404, `${label}: ${m} ${url} -> ${r.statusCode}`);
    // Indistinguishable from a route that doesn't exist.
    assert.deepEqual(r.json(), unknown.json(), `${label}: ${m} ${url} body`);
  }
}

test("parseEmailList: trims, lowercases, drops junk; empty means nobody", () => {
  assert.deepEqual(parseEmailList(" A@Example.com, b@example.org ,, not-an-email, a@example.com"), ["a@example.com", "b@example.org"]);
  assert.deepEqual(parseEmailList(""), []);
  assert.deepEqual(parseEmailList(undefined), []);
});

test("live Google sign-in with the listed, verified email is admin", async () => {
  const w = await world();
  const admin = await w.google({ email: ADMIN_EMAIL });
  const me = (await admin("GET", "/api/auth/me")).json();
  assert.equal(me.is_admin, true);
  const row = w.db.prepare("SELECT auth_method, auth_identity_id FROM sessions WHERE caregiver_id = ?").get(me.caregiver.id);
  assert.equal(row.auth_method, "google");
  assert.ok(row.auth_identity_id);
  const users = await admin("GET", "/api/admin/users");
  assert.equal(users.statusCode, 200, users.body);
  const parent = users.json().users.find((u) => u.id === w.caregiverId);
  assert.deepEqual(parent.sign_in_methods, ["password"]);
  assert.equal(parent.memberships.length, 1);
  assert.equal(parent.memberships[0].role, "parent");
  assert.equal(parent.memberships[0].child_display_name, "Patient 1");
  const self = users.json().users.find((u) => u.is_you);
  assert.deepEqual(self.sign_in_methods, ["google"]);
  assert.equal(self.is_admin_account, true);
  // Search
  const found = (await admin("GET", `/api/admin/users?q=${encodeURIComponent(w.email.slice(0, 8).toUpperCase())}`)).json().users;
  assert.deepEqual(found.map((u) => u.id), [w.caregiverId]);
  // Unknown query keys are rejected.
  assert.equal((await admin("GET", "/api/admin/users?q=a&admin=1")).statusCode, 400);
});

test("the same email via password sign-in or the test Google account is never admin", async () => {
  const w = await world();
  w.account(ADMIN_EMAIL, { pw: "synthetic-pass-1" });
  // Google links to the existing password account; the Google session is admin...
  const viaGoogle = await w.google({ email: ADMIN_EMAIL });
  assert.equal((await viaGoogle("GET", "/api/auth/me")).json().is_admin, true);
  // ...the password session for the same account is not.
  const viaPassword = await w.password(ADMIN_EMAIL, "synthetic-pass-1");
  await assertNoAdmin(viaPassword, "password");
  // The development test-account flow, even with live Google configured afterwards.
  const viaMock = await w.mockGoogleLogin(ADMIN_EMAIL);
  assert.equal(w.db.prepare("SELECT COUNT(*) n FROM sessions WHERE auth_method = 'google_mock'").get().n, 1);
  await assertNoAdmin(viaMock, "mock google");
});

test("non-admins and signed-out visitors can't find the admin area", async () => {
  const w = await world();
  await assertNoAdmin(w.parent, "parent");
  const other = await w.google({ email: "someone.else@example.com" });
  await assertNoAdmin(other, "other google user");
  // Signed out: the same 401 as any other API path.
  for (const [m, url, body] of ADMIN_ROUTES) assert.equal((await w.anon(m, url, body)).statusCode, 401, `${m} ${url}`);
  // A non-admin's write does nothing.
  await w.parent("POST", `/api/admin/users/${w.caregiverId}/disable`, { reason: "nope" });
  assert.equal(w.db.prepare("SELECT disabled_at FROM caregivers WHERE id = ?").get(w.caregiverId).disabled_at, null);
});

test("ADMIN_EMAILS empty => nobody is admin", async () => {
  const w = await world({ adminEmails: "" });
  const g = await w.google({ email: ADMIN_EMAIL });
  await assertNoAdmin(g, "empty list");
});

test("emails compare case-insensitively", async () => {
  const w = await world({ adminEmails: "ADMIN@EXAMPLE.ORG" });
  w.account("admin@example.org");
  const g = await w.google({ email: "admin@example.org" });
  assert.equal((await g("GET", "/api/auth/me")).json().is_admin, true);
  assert.equal((await g("GET", "/api/admin/users")).statusCode, 200);
});

test("the identity's email must match the account, be verified, and the session be recent", async () => {
  const w = await world();
  // A Google account that later changes its email to the admin address doesn't become that account.
  await w.google({ email: "first.address@example.com", sub: "stable-sub-1" });
  const changed = await w.google({ email: ADMIN_EMAIL, sub: "stable-sub-1" });
  assert.equal((await changed("GET", "/api/auth/me")).json().is_admin, false);

  const admin = await w.google({ email: ADMIN_EMAIL, sub: "admin-sub" });
  assert.equal((await admin("GET", "/api/auth/me")).json().is_admin, true);
  const adminId = w.idOf(ADMIN_EMAIL);
  // Not verified at sign-in (e.g. a row written before verification was recorded): not admin.
  w.db.prepare("UPDATE oauth_identities SET email_verified_at = NULL WHERE subject = 'admin-sub'").run();
  assert.equal((await admin("GET", "/api/auth/me")).json().is_admin, false);
  w.db.prepare("UPDATE oauth_identities SET email_verified_at = ? WHERE subject = 'admin-sub'").run(new Date().toISOString());
  assert.equal((await admin("GET", "/api/auth/me")).json().is_admin, true);
  // Unverified Google email: sign-in itself is refused.
  const unverified = await w.googleCallback({ email: ADMIN_EMAIL, sub: "admin-sub", email_verified: false });
  assert.match(unverified.headers.location, /reason=email_not_verified/);
  // Older than ADMIN_SESSION_MAX_HOURS: no longer admin (still signed in).
  w.db.prepare("UPDATE sessions SET created_at = ? WHERE caregiver_id = ?").run(new Date(Date.now() - 13 * 3600_000).toISOString(), adminId);
  const me = await admin("GET", "/api/auth/me");
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().is_admin, false);
  // Live Google switched off: no admins.
  w.db.prepare("UPDATE sessions SET created_at = ? WHERE caregiver_id = ?").run(new Date().toISOString(), adminId);
  const prev = config.google.oauthClientSecret;
  config.google.oauthClientSecret = undefined;
  assert.equal((await admin("GET", "/api/auth/me")).json().is_admin, false);
  config.google.oauthClientSecret = prev;
  assert.equal((await admin("GET", "/api/auth/me")).json().is_admin, true);
});

test("disabling ends every session at once and blocks password and Google sign-in; enabling restores", async () => {
  const w = await world();
  const admin = await w.google({ email: ADMIN_EMAIL });
  const targetEmail = "sam.sitter@example.com";
  const targetId = w.account(targetEmail, { role: "babysitter" });
  const viaPassword = await w.password(targetEmail, "synthetic-pass-1");
  const viaGoogle = await w.google({ email: targetEmail });
  assert.equal((await viaPassword("GET", "/api/auth/me")).statusCode, 200);
  // An outstanding invite attributed to the target (babysitters can't create invites themselves).
  const inv = (await w.parent("POST", `/api/children/${w.patientId}/invites`, { role: "relative" })).json();
  w.db.prepare("UPDATE family_invites SET created_by = ? WHERE id = ?").run(targetId, inv.id);

  assert.equal((await admin("POST", `/api/admin/users/${targetId}/disable`, {})).statusCode, 400); // reason required
  assert.equal((await admin("POST", `/api/admin/users/${targetId}/disable`, { reason: "spam", extra: 1 })).statusCode, 400); // strict
  const r = await admin("POST", `/api/admin/users/${targetId}/disable`, { reason: "Synthetic abuse report" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().sessions_ended, 2);
  assert.equal(r.json().invites_revoked, 1);
  assert.equal(w.db.prepare("SELECT COUNT(*) n FROM sessions WHERE caregiver_id = ?").get(targetId).n, 0);
  assert.equal((await viaPassword("GET", "/api/auth/me")).statusCode, 401);
  assert.equal((await viaGoogle("GET", "/api/auth/me")).statusCode, 401);
  // Both sign-in methods refused (the right password gets a clear message; a wrong one learns nothing).
  const pw = await w.passwordLoginRaw(targetEmail, "synthetic-pass-1");
  assert.equal(pw.statusCode, 403);
  assert.equal(pw.json().error.code, "account_disabled");
  assert.equal((await w.passwordLoginRaw(targetEmail, "wrong-password")).statusCode, 401);
  const g = await w.googleCallback({ email: targetEmail });
  assert.match(g.headers.location, /reason=account_disabled/);
  assert.equal(g.headers["set-cookie"], undefined);
  const listed = (await admin("GET", "/api/admin/users")).json().users.find((u) => u.id === targetId);
  assert.equal(listed.disabled.reason, "Synthetic abuse report");
  assert.equal((await admin("POST", `/api/admin/users/${targetId}/disable`, { reason: "again" })).statusCode, 409);

  assert.equal((await admin("POST", `/api/admin/users/${targetId}/enable`, {})).statusCode, 200);
  assert.equal((await w.passwordLoginRaw(targetEmail, "synthetic-pass-1")).statusCode, 200);
  assert.equal((await admin("POST", `/api/admin/users/${targetId}/enable`)).statusCode, 409);
});

test("a disabled account's existing session is refused by readSession", async () => {
  const w = await world();
  w.db.prepare("UPDATE caregivers SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), w.caregiverId);
  assert.equal((await w.parent("GET", "/api/auth/me")).statusCode, 401);
  assert.equal(w.db.prepare("SELECT COUNT(*) n FROM sessions WHERE caregiver_id = ?").get(w.caregiverId).n, 0);
});

test("admins can't disable themselves or another admin", async () => {
  const w = await world({ adminEmails: `${ADMIN_EMAIL}, second.admin@example.com` });
  const admin = await w.google({ email: ADMIN_EMAIL });
  const adminId = w.idOf(ADMIN_EMAIL);
  const self = await admin("POST", `/api/admin/users/${adminId}/disable`, { reason: "oops" });
  assert.equal(self.statusCode, 409);
  assert.equal(self.json().error.code, "cannot_disable_self");
  // Another listed admin, even one that only ever used a password (so is not an admin right now).
  const otherId = w.account("Second.Admin@example.com");
  const other = await admin("POST", `/api/admin/users/${otherId}/disable`, { reason: "coup" });
  assert.equal(other.statusCode, 409);
  assert.equal(other.json().error.code, "cannot_disable_admin");
  assert.equal(w.db.prepare("SELECT COUNT(*) n FROM caregivers WHERE disabled_at IS NOT NULL").get().n, 0);
  assert.equal((await admin("POST", "/api/admin/users/no-such-user/disable", { reason: "ghost" })).statusCode, 404);
});

test("membership edits respect last-parent protection and never touch the admin's own access", async () => {
  const w = await world();
  const admin = await w.google({ email: ADMIN_EMAIL });
  const adminId = w.idOf(ADMIN_EMAIL);
  const sitterId = w.account("sitter.two@example.com", { role: "babysitter" });
  const url = (cg) => `/api/admin/memberships/${cg}/${w.patientId}`;

  // The only parent can't be demoted, given an expiry, or removed.
  let r = await admin("PATCH", url(w.caregiverId), { role: "relative" });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error.code, "last_parent");
  r = await admin("PATCH", url(w.caregiverId), { access_expires_at: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal(r.statusCode, 409);
  r = await admin("DELETE", url(w.caregiverId));
  assert.equal(r.statusCode, 409);
  assert.equal(w.db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ?").get(w.caregiverId).role, "parent");

  // Validation: strict body, known roles, ISO date-times, something to change.
  for (const bad of [{}, { role: "superuser" }, { role: "relative", permissions: ["members.manage"] }, { access_expires_at: "tomorrow" }])
    assert.equal((await admin("PATCH", url(sitterId), bad)).statusCode, 400, JSON.stringify(bad));

  const exp = new Date(Date.now() + 2 * 3600_000).toISOString();
  r = await admin("PATCH", url(sitterId), { role: "relative", access_expires_at: exp });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().membership.role, "relative");
  assert.equal(r.json().membership.access_expires_at, exp);

  // Promote the sitter to parent; now the original parent may be demoted.
  assert.equal((await admin("PATCH", url(sitterId), { role: "parent", access_expires_at: null })).statusCode, 200);
  assert.equal((await admin("PATCH", url(w.caregiverId), { role: "family_caregiver" })).statusCode, 200);
  // ...and the new sole parent is protected again.
  assert.equal((await admin("DELETE", url(sitterId))).statusCode, 409);
  assert.equal((await admin("DELETE", url(w.caregiverId))).statusCode, 200);
  assert.equal((await admin("DELETE", url(w.caregiverId))).statusCode, 404);

  // The admin's own memberships can't be changed through the admin API.
  w.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, created_at) VALUES (?,?,?,?,?)").run(adminId, w.patientId, "relative", "reminder", new Date().toISOString());
  r = await admin("PATCH", url(adminId), { role: "parent" });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error.code, "cannot_change_self");
  assert.equal(w.db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ?").get(adminId).role, "relative");
});

test("admin is not a medical role: no access to a child's records without membership", async () => {
  const w = await world();
  const admin = await w.google({ email: ADMIN_EMAIL });
  const pid = w.patientId;
  for (const [m, url, body] of [
    ["GET", `/api/patients/${pid}`],
    ["POST", `/api/patients/${pid}/activate`],
    ["GET", `/api/patients/${pid}/documents`],
    ["GET", `/api/patients/${pid}/offline-bundle`],
    ["GET", `/api/children/${pid}`],
    ["GET", `/api/children/${pid}/members`],
    ["POST", `/api/patients/${pid}/tools/list_medications`, {}],
  ]) {
    const r = await admin(m, url, body);
    assert.ok([403, 404].includes(r.statusCode), `${m} ${url} -> ${r.statusCode}`);
  }
  assert.deepEqual((await admin("GET", "/api/patients")).json().patients, []);
  // The admin's user list carries names and memberships only, nothing medical.
  const body = (await admin("GET", "/api/admin/users")).body;
  assert.doesNotMatch(body, /medication|diagnos|allerg|dob/i);
});

test("invites: admin sees outstanding ones and can revoke; revoked invites can't be used", async () => {
  const w = await world();
  const admin = await w.google({ email: ADMIN_EMAIL });
  const inv = (await w.parent("POST", `/api/children/${w.patientId}/invites`, { role: "babysitter", relationship: "Sitter" })).json();
  const list = (await admin("GET", "/api/admin/invites")).json().invites;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, inv.id);
  assert.equal(list[0].child_display_name, "Patient 1");
  assert.equal(list[0].token_hash, undefined);
  assert.equal((await admin("POST", `/api/admin/invites/${inv.id}/revoke`, {})).statusCode, 200);
  assert.equal((await admin("POST", `/api/admin/invites/${inv.id}/revoke`, {})).statusCode, 409);
  assert.equal((await admin("POST", "/api/admin/invites/nope/revoke", {})).statusCode, 404);
  assert.equal((await admin("GET", "/api/admin/invites")).json().invites.length, 0);
  const token = inv.url.split("/invite/")[1];
  const joiner = await w.google({ email: "joiner@example.com" });
  assert.equal((await joiner("POST", `/api/invites/${token}/accept`)).statusCode, 410);
});

test("every admin action is audited (actor 'admin', caregiver_id = the admin), newest first", async () => {
  const w = await world();
  const admin = await w.google({ email: ADMIN_EMAIL });
  const adminId = w.idOf(ADMIN_EMAIL);
  const sitterId = w.account("audited.sitter@example.com", { role: "babysitter" });
  await admin("POST", `/api/admin/users/${sitterId}/disable`, { reason: "audit check" });
  await admin("POST", `/api/admin/users/${sitterId}/enable`, {});
  await admin("PATCH", `/api/admin/memberships/${sitterId}/${w.patientId}`, { role: "relative" });
  const inv = (await w.parent("POST", `/api/children/${w.patientId}/invites`, {})).json();
  await admin("POST", `/api/admin/invites/${inv.id}/revoke`, {});
  await admin("DELETE", `/api/admin/memberships/${sitterId}/${w.patientId}`);
  // A refused action writes nothing.
  await admin("DELETE", `/api/admin/memberships/${w.caregiverId}/${w.patientId}`);

  const rows = w.db.prepare("SELECT caregiver_id, actor, action FROM audit_log WHERE actor = 'admin' ORDER BY rowid").all();
  assert.deepEqual(rows.map((r) => r.action), ["admin:user_disabled", "admin:user_enabled", "admin:membership_updated", "admin:invite_revoked", "admin:membership_removed"]);
  assert.ok(rows.every((r) => r.caregiver_id === adminId));

  const entries = (await admin("GET", "/api/admin/audit")).json().entries;
  assert.deepEqual(entries.map((e) => e.action), rows.map((r) => r.action).reverse());
  assert.equal(entries.at(-1).details.reason, "audit check");
  assert.equal(entries[0].admin_email, ADMIN_EMAIL);
  // Family actions by parents don't show up in the admin trail.
  assert.ok(!entries.some((e) => e.action.startsWith("family:")));
  assert.equal((await admin("GET", "/api/admin/audit?limit=2")).json().entries.length, 2);
  assert.equal((await admin("GET", "/api/admin/audit?limit=100000")).statusCode, 400);
});
