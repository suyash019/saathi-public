// "Continue with Google": OpenID Connect sign-in with Google's endpoints faked through an injected fetch.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { config } from "../../server/config.js";
import { buildApp } from "../../server/app.js";
import { createCaregiver, authenticate, verifyPassword, NO_PASSWORD } from "../../server/security/auth.js";
import { safeReturnTo, TOKEN_URL, USERINFO_URL } from "../../server/family/google-signin.js";

const saved = { ...config.google, env: config.env };
const live = () => Object.assign(config.google, { oauthClientId: "test-client.apps.googleusercontent.com", oauthClientSecret: "test-secret", signInRedirectUri: "http://localhost:4177/api/auth/google/callback" });
const mock = () => Object.assign(config.google, { oauthClientId: undefined, oauthClientSecret: undefined });
after(() => {
  Object.assign(config.google, saved);
  config.env = saved.env;
});

/** A fake Google: records requests and answers the token and userinfo endpoints. */
function fakeGoogle(profile, { tokenOk = true } = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (String(url) === TOKEN_URL) return tokenOk ? json(200, { access_token: "fake-access", id_token: "x.y.z", expires_in: 3600, token_type: "Bearer" }) : json(400, { error: "invalid_grant" });
    if (String(url) === USERINFO_URL) return json(200, profile);
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetch, calls };
}

async function appWith(profile, opts) {
  const t = await setup();
  const google = fakeGoogle(profile, opts);
  const app = await buildApp({ db: t.db, logger: false, services: { fetch: google.fetch } });
  return { ...t, app, google };
}

// The browser-binding cookie set by /start, per state (red-team finding 9).
const bindings = new Map();
const bindingCookie = (r) => [r.headers["set-cookie"]].flat().find((c) => c?.startsWith("saathi_oauth_binding="))?.split(";")[0];

async function start(app, returnTo) {
  const r = await app.inject({ method: "GET", url: `/api/auth/google/start${returnTo === undefined ? "" : `?returnTo=${encodeURIComponent(returnTo)}`}` });
  assert.equal(r.statusCode, 302, r.body);
  const loc = new URL(r.headers.location, "http://localhost");
  const state = loc.searchParams.get("state");
  const cookie = bindingCookie(r);
  assert.match(cookie ?? "", /^saathi_oauth_binding=/, "start sets the browser-binding cookie");
  assert.match([r.headers["set-cookie"]].flat().join(";"), /HttpOnly/i);
  bindings.set(state, cookie);
  return { loc, state, cookie };
}

const callback = (app, state, code = "auth-code", cookie = bindings.get(state)) =>
  app.inject({ method: "GET", url: `/api/auth/google/callback?state=${encodeURIComponent(state)}&code=${code}`, headers: cookie ? { cookie } : {} });

test("start sends the browser to Google with PKCE, a state, openid email profile and select_account", async () => {
  live();
  const t = await appWith({});
  const { loc, state } = await start(t.app, "/invite/abc");
  assert.equal(loc.origin, "https://accounts.google.com");
  assert.equal(loc.searchParams.get("scope"), "openid email profile");
  assert.equal(loc.searchParams.get("prompt"), "select_account");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  assert.ok(loc.searchParams.get("code_challenge"));
  assert.equal(loc.searchParams.get("redirect_uri"), "http://localhost:4177/api/auth/google/callback");
  assert.ok(state && state.length >= 40);
  // Only the hash of the state is stored.
  const rows = t.db.prepare("SELECT state_hash FROM oauth_login_states").all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].state_hash, state);
});

test("a new verified Google user gets an account and a session, and lands on the requested page", async () => {
  live();
  const t = await appWith({ sub: "g-123", email: "Sam.Sitter@example.com", email_verified: true, name: "Sam Sitter" });
  const { state } = await start(t.app, "/invite/tok123?x=1");
  const r = await callback(t.app, state);
  assert.equal(r.statusCode, 302, r.body);
  assert.equal(r.headers.location, "/invite/tok123?x=1");
  const cookie = r.headers["set-cookie"].split(";")[0];
  const me = await t.app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().caregiver.email, "sam.sitter@example.com");
  assert.equal(me.json().caregiver.name, "Sam Sitter");
  // The token exchange used the PKCE verifier and the sign-in redirect URI.
  const tokenCall = t.google.calls.find((c) => c.url.includes("oauth2.googleapis.com/token"));
  const body = new URLSearchParams(tokenCall.opts.body);
  assert.ok(body.get("code_verifier"));
  assert.equal(body.get("grant_type"), "authorization_code");
  // OAuth-only accounts have no usable password.
  const row = t.db.prepare("SELECT password_hash FROM caregivers WHERE email = ?").get("sam.sitter@example.com");
  assert.equal(row.password_hash, NO_PASSWORD);
  assert.equal(verifyPassword("oauth-only", NO_PASSWORD), false);
  assert.equal(verifyPassword("", NO_PASSWORD), false);
  assert.equal(authenticate(t.db, "sam.sitter@example.com", "no-password"), null);
  // Signing in again with the same Google subject reuses the account.
  const again = await callback(t.app, (await start(t.app, "/")).state);
  assert.equal(again.statusCode, 302);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM caregivers WHERE email = ?").get("sam.sitter@example.com").n, 1);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM oauth_identities").get().n, 1);
});

test("an existing account with the same verified email is linked, and its password still works", async () => {
  live();
  const t = await appWith({ sub: "g-456", email: "kamala.test@example.com", email_verified: true, name: "Kamala" });
  const existing = createCaregiver(t.db, { email: "kamala.test@example.com", name: "Kamala Rao", password: "kamala-password-1" });
  const r = await callback(t.app, (await start(t.app)).state);
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location, "/profiles");
  const ident = t.db.prepare("SELECT caregiver_id, provider, subject FROM oauth_identities").get();
  assert.equal(ident.caregiver_id, existing);
  assert.equal(ident.subject, "g-456");
  assert.equal(authenticate(t.db, "kamala.test@example.com", "kamala-password-1"), existing);
});

test("an unverified Google email is refused and creates nothing", async () => {
  live();
  const t = await appWith({ sub: "g-789", email: "unverified@example.com", email_verified: false });
  const r = await callback(t.app, (await start(t.app)).state);
  assert.equal(r.statusCode, 302);
  assert.match(r.headers.location, /^\/login\?google=error&reason=email_not_verified/);
  assert.equal(r.headers["set-cookie"], undefined);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM caregivers WHERE email = ?").get("unverified@example.com").n, 0);
});

test("a forged, reused or missing state is refused before Google is called", async () => {
  live();
  const t = await appWith({ sub: "g-1", email: "x@example.com", email_verified: true });
  const forged = await callback(t.app, "not-a-real-state-value-000000000000000");
  assert.match(forged.headers.location, /reason=invalid_state/);
  assert.equal(t.google.calls.length, 0);
  const missing = await t.app.inject({ method: "GET", url: "/api/auth/google/callback?code=abc" });
  assert.match(missing.headers.location, /reason=invalid_state/);
  const { state } = await start(t.app);
  assert.equal((await callback(t.app, state)).statusCode, 302);
  const reused = await callback(t.app, state);
  assert.match(reused.headers.location, /reason=invalid_state/);
  // Google refusing the code is an error too, never a session.
  const t2 = await appWith({}, { tokenOk: false });
  const refused = await callback(t2.app, (await start(t2.app)).state);
  assert.match(refused.headers.location, /reason=oauth_failed/);
  assert.equal(refused.headers["set-cookie"], undefined);
  // The user pressing "cancel" at Google.
  const cancelled = await t.app.inject({ method: "GET", url: "/api/auth/google/callback?error=access_denied" });
  assert.match(cancelled.headers.location, /reason=access_denied/);
});

test("returnTo can never send the browser to another site", async () => {
  for (const bad of ["https://evil.example/x", "//evil.example", "/\\evil.example", "\\\\evil.example", "javascript:alert(1)", "/api/auth/logout", "", "http:/evil.example", "/%0d%0aSet-Cookie:x", "/\tevil"]) {
    const v = safeReturnTo(bad);
    assert.ok(v === "/profiles" || (v.startsWith("/") && !v.startsWith("//") && !v.includes("\\")), `${bad} -> ${v}`);
    assert.ok(!/evil\.example$/.test(new URL(v, "http://localhost").host), `${bad} -> ${v}`);
  }
  assert.equal(safeReturnTo("https://evil.example/x"), "/profiles");
  assert.equal(safeReturnTo("//evil.example"), "/profiles");
  assert.equal(safeReturnTo("/children/abc?tab=family#qr"), "/children/abc?tab=family#qr");
  // A schedule-change alert link survives the sign-in round trip with its query string.
  assert.equal(safeReturnTo("/children/abc?tab=schedule&highlight=task-1"), "/children/abc?tab=schedule&highlight=task-1");
  live();
  const t = await appWith({ sub: "g-2", email: "y@example.com", email_verified: true });
  const r = await callback(t.app, (await start(t.app, "https://evil.example/steal")).state);
  assert.equal(r.headers.location, "/profiles");
  const deep = await callback(t.app, (await start(t.app, "/children/abc?tab=schedule&highlight=task-1")).state);
  assert.equal(deep.headers.location, "/children/abc?tab=schedule&highlight=task-1");
});

test("without Google credentials a labeled test account works locally and is refused in production", async () => {
  mock();
  const t = await setup();
  const { loc, state, cookie } = await start(t.app, "/children");
  assert.equal(loc.pathname, "/api/auth/google/mock");
  const page = await t.app.inject({ method: "GET", url: `/api/auth/google/mock?state=${encodeURIComponent(state)}` });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Test Google account/);
  assert.match(page.body, /Development only/);
  const post = await t.app.inject({
    method: "POST",
    url: "/api/auth/google/mock",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    payload: new URLSearchParams({ state, email: "dev.sitter@example.com", name: "Dev Sitter" }).toString(),
  });
  assert.equal(post.statusCode, 302, post.body);
  assert.equal(post.headers.location, "/children");
  assert.ok(post.headers["set-cookie"]);
  assert.equal(t.db.prepare("SELECT provider FROM oauth_identities").get().provider, "google-mock");

  config.env = "production";
  try {
    const refused = await t.app.inject({ method: "GET", url: "/api/auth/google/start" });
    assert.match(refused.headers.location, /reason=google_signin_unavailable/);
    const form = await t.app.inject({ method: "GET", url: `/api/auth/google/mock?state=x` });
    assert.equal(form.statusCode, 404);
  } finally {
    config.env = saved.env;
  }
});

test("a callback link opened in another browser (no or wrong binding cookie) doesn't sign it in", async () => {
  live();
  const t = await appWith({ sub: "g-attacker", email: "attacker@example.com", email_verified: true, name: "Attacker" });
  const { state } = await start(t.app, "/profiles");
  const victim = await callback(t.app, state, "auth-code", null);
  assert.equal(victim.statusCode, 302);
  assert.match(victim.headers.location, /google=error&reason=invalid_state/);
  assert.ok(![victim.headers["set-cookie"]].flat().some((c) => c?.startsWith("caregiver_session=") || c?.startsWith("saathi_session=")), "no session cookie");
  const other = await start(t.app, "/profiles");
  const wrong = await callback(t.app, other.state, "auth-code", "saathi_oauth_binding=not-the-right-one");
  assert.match(wrong.headers.location, /reason=invalid_state/);
  assert.equal(t.google.calls.length, 0, "Google's token endpoint is never called");
});

test("normalised paths can't turn the return address into another host", () => {
  for (const bad of ["/.//evil.example/phish", "/a/..//evil.example", "/%2e//evil.example", "/./\evil.example"]) {
    const v = safeReturnTo(bad);
    assert.ok(!v.startsWith("//"), `${bad} -> ${v}`);
    assert.equal(new URL(v, "http://localhost").host, "localhost", `${bad} -> ${v}`);
  }
  assert.equal(safeReturnTo("/.//evil.example/phish"), "/profiles");
});
