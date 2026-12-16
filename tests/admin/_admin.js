// Admin test world: a parent with a child (password session), a fake Google, and helpers to sign in
// through the live Google flow, the development test-account flow, or a password. Synthetic data only.
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { config, parseEmailList } from "../../server/config.js";
import { buildApp } from "../../server/app.js";
import { createCaregiver } from "../../server/security/auth.js";
import { TOKEN_URL, USERINFO_URL } from "../../server/family/google-signin.js";

export const ADMIN_EMAIL = "admin@example.org";
const saved = { google: { ...config.google }, adminEmails: config.adminEmails, adminSessionMaxHours: config.adminSessionMaxHours };

export const liveGoogle = () =>
  Object.assign(config.google, { oauthClientId: "test-client.apps.googleusercontent.com", oauthClientSecret: "test-secret", signInRedirectUri: "http://localhost:4177/api/auth/google/callback" });
export const mockGoogle = () => Object.assign(config.google, { oauthClientId: undefined, oauthClientSecret: undefined });
export const setAdminEmails = (v) => (config.adminEmails = parseEmailList(v));
export function restoreConfig() {
  Object.assign(config.google, saved.google);
  config.adminEmails = saved.adminEmails;
  config.adminSessionMaxHours = saved.adminSessionMaxHours;
}

const cookieOf = (res) => {
  const h = res.headers["set-cookie"];
  const first = Array.isArray(h) ? h[0] : h;
  assert.ok(first, `no session cookie (status ${res.statusCode}, location ${res.headers.location})`);
  return first.split(";")[0];
};

export async function world({ adminEmails = ADMIN_EMAIL } = {}) {
  liveGoogle();
  setAdminEmails(adminEmails);
  const t = await setup();
  let profile = null;
  const fetch = async (url) => {
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (String(url) === TOKEN_URL) return json(200, { access_token: "fake-access", expires_in: 3600, token_type: "Bearer" });
    if (String(url) === USERINFO_URL) return json(200, profile);
    throw new Error(`unexpected fetch ${url}`);
  };
  const app = await buildApp({ db: t.db, logger: false, services: { fetch } });

  const as = (cookie) => (method, url, payload, headers = {}) =>
    app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), "x-requested-with": "caregiver-app", ...headers } });

  /** Live "Continue with Google". Returns the raw callback response. */
  async function googleCallback(p) {
    profile = { sub: `google-sub-${p.email.toLowerCase()}`, email_verified: true, name: "Synthetic Person", ...p };
    const s = await app.inject({ method: "GET", url: "/api/auth/google/start" });
    const state = new URL(s.headers.location).searchParams.get("state");
    const binding = [s.headers["set-cookie"]].flat().find((c) => c?.startsWith("saathi_oauth_binding="))?.split(";")[0];
    return app.inject({ method: "GET", url: `/api/auth/google/callback?state=${encodeURIComponent(state)}&code=fake-code`, headers: { cookie: binding } });
  }
  async function google(p) {
    const r = await googleCallback(p);
    assert.equal(r.statusCode, 302);
    return as(cookieOf(r));
  }
  /** The development test-account form (mock mode). Leaves live Google configured afterwards. */
  async function mockGoogleLogin(email) {
    mockGoogle();
    try {
      const s = await app.inject({ method: "GET", url: "/api/auth/google/start" });
      const state = new URL(s.headers.location, "http://localhost").searchParams.get("state");
      const binding = [s.headers["set-cookie"]].flat().find((c) => c?.startsWith("saathi_oauth_binding="))?.split(";")[0];
      const r = await app.inject({
        method: "POST",
        url: "/api/auth/google/mock",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: binding },
        payload: new URLSearchParams({ state, email, name: "Mock Person" }).toString(),
      });
      return as(cookieOf(r));
    } finally {
      liveGoogle();
    }
  }
  const passwordLoginRaw = (email, password) => as(null)("POST", "/api/auth/login", { email, password });
  async function password(email, pw) {
    const r = await passwordLoginRaw(email, pw);
    assert.equal(r.statusCode, 200, r.body);
    return as(cookieOf(r));
  }
  /** A plain account with a password, optionally a member of the child. */
  function account(email, { pw = "synthetic-pass-1", role = null, name = "Synthetic Member" } = {}) {
    const id = createCaregiver(t.db, { email, name, password: pw });
    if (role)
      t.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, created_at) VALUES (?,?,?,?,?)").run(id, t.patientId, role, "reminder", new Date().toISOString());
    return id;
  }
  const idOf = (email) => t.db.prepare("SELECT id FROM caregivers WHERE email = ?").get(email)?.id;
  t.db.prepare("UPDATE caregiver_patients SET role = 'parent' WHERE caregiver_id = ?").run(t.caregiverId);

  return { ...t, app, parent: as(t.cookie), anon: as(null), google, googleCallback, mockGoogleLogin, password, passwordLoginRaw, account, idOf };
}
