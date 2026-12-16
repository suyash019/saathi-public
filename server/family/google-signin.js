// "Continue with Google": OpenID Connect sign-in (authorization code + PKCE, scopes openid email profile).
//
// - The state is random, single use, expires in 10 minutes and only its sha256 is stored, together with
//   the PKCE verifier (encrypted) and the validated same-origin return path.
// - The callback exchanges the code at Google's token endpoint, reads the userinfo endpoint and requires a
//   verified email. The account is found by (provider, sub); otherwise an existing account with the same
//   verified email is linked; otherwise a new account is created with an unusable password.
// - Mock mode (no GOOGLE_OAUTH_CLIENT_ID/SECRET): a clearly labeled "test Google account" form on this
//   server stands in for Google. It is refused in production and on non-local hosts unless
//   GOOGLE_SIGNIN_MOCK=1 is set explicitly.
import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { plain, transaction } from "../db/connection.js";
import { createCaregiver, encryptString, decryptString, DISABLED_MESSAGE } from "../security/auth.js";
import { AppError, badRequest, newId, nowIso } from "../lib/util.js";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export const SCOPES = "openid email profile";
const STATE_TTL_MS = 10 * 60_000;

const sha256hex = (s) => createHash("sha256").update(String(s)).digest("hex");
const b64url = (buf) => Buffer.from(buf).toString("base64url");

export const googleSignInMode = () => (config.google.oauthClientId && config.google.oauthClientSecret ? "live" : "mock");

/** The test-account flow is for local development only. */
export function mockSignInAllowed() {
  if (config.env === "production") return false;
  if (process.env.GOOGLE_SIGNIN_MOCK === "1") return true;
  try {
    const host = new URL(config.appBaseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost") || host.endsWith(".test");
  } catch {
    return false;
  }
}

/**
 * A safe place to land after sign-in: a same-origin path only. Anything else (absolute URLs,
 * protocol-relative //host, backslashes, control characters, API paths) falls back to the default.
 */
export function safeReturnTo(value, fallback = "/profiles") {
  if (typeof value !== "string" || !value || value.length > 500) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  let u;
  try {
    u = new URL(value, "http://same-origin.invalid");
  } catch {
    return fallback;
  }
  if (u.origin !== "http://same-origin.invalid") return fallback;
  if (u.pathname.startsWith("/api/") || u.pathname === "/login") return fallback;
  const out = `${u.pathname}${u.search}${u.hash}`;
  // The parser normalises "/./" and "/a/..": the result must still be a single-slash path on this origin
  // ("/.//evil.example" used to become "//evil.example", red-team finding 8).
  if (!out.startsWith("/") || out.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(out)) return fallback;
  let again;
  try {
    again = new URL(out, "http://same-origin.invalid");
  } catch {
    return fallback;
  }
  if (again.origin !== "http://same-origin.invalid" || again.pathname !== u.pathname) return fallback;
  return out;
}

/** Name of the short-lived cookie that ties a sign-in state to the browser that started it. */
export const OAUTH_BINDING_COOKIE = "saathi_oauth_binding";

/** Create a single-use state (+ PKCE verifier) and return where to send the browser. */
export function startGoogleSignIn(db, { returnTo, now = new Date() } = {}) {
  const mode = googleSignInMode();
  if (mode === "mock" && !mockSignInAllowed())
    throw new AppError(503, "google_signin_unavailable", "Google sign-in is not configured on this server. Sign in with email and password.");
  db.prepare("DELETE FROM oauth_login_states WHERE expires_at < ?").run(now.toISOString());
  const state = b64url(randomBytes(32));
  const verifier = b64url(randomBytes(48));
  const nonce = b64url(randomBytes(16));
  const binding = b64url(randomBytes(24));
  db.prepare("INSERT INTO oauth_login_states(state_hash, provider, code_verifier_encrypted, nonce, return_to, created_at, expires_at, browser_binding_hash) VALUES (?,?,?,?,?,?,?,?)").run(
    sha256hex(state),
    mode === "live" ? "google" : "google-mock",
    encryptString(verifier),
    nonce,
    safeReturnTo(returnTo),
    now.toISOString(),
    new Date(now.getTime() + STATE_TTL_MS).toISOString(),
    sha256hex(binding),
  );
  if (mode === "mock") return { mode, state, binding, url: `/api/auth/google/mock?state=${encodeURIComponent(state)}` };
  const params = new URLSearchParams({
    client_id: config.google.oauthClientId,
    redirect_uri: config.google.signInRedirectUri,
    response_type: "code",
    scope: SCOPES,
    prompt: "select_account",
    state,
    nonce,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  });
  return { mode, state, binding, url: `${AUTH_URL}?${params}` };
}

/** Consume a state (single use). Throws invalid_state when unknown, expired or for another provider. */
function takeState(db, state, provider, now, binding) {
  if (!state || typeof state !== "string") throw new AppError(400, "invalid_state", "This sign-in link expired or was already used. Please start again.");
  const h = sha256hex(state);
  const row = plain(db.prepare("SELECT * FROM oauth_login_states WHERE state_hash = ?").get(h));
  db.prepare("DELETE FROM oauth_login_states WHERE state_hash = ?").run(h);
  if (!row || row.provider !== provider || row.expires_at < now.toISOString())
    throw new AppError(400, "invalid_state", "This sign-in link expired or was already used. Please start again.");
  // Only the browser that started this sign-in may finish it (login CSRF, red-team finding 9).
  if (!row.browser_binding_hash || typeof binding !== "string" || !binding || sha256hex(binding) !== row.browser_binding_hash)
    throw new AppError(400, "invalid_state", "This sign-in didn't start in this browser. Please start again.");
  return row;
}

/** Peek without consuming (the mock form page shows itself only for a live state). */
export function mockStateValid(db, state, now = new Date()) {
  if (!state || typeof state !== "string") return false;
  const row = plain(db.prepare("SELECT provider, expires_at FROM oauth_login_states WHERE state_hash = ?").get(sha256hex(state)));
  return Boolean(row && row.provider === "google-mock" && row.expires_at >= now.toISOString());
}

/** Live callback: code -> tokens -> userinfo -> caregiver. */
export async function completeGoogleSignIn(db, { state, code, binding, fetchImpl = globalThis.fetch, now = new Date() }) {
  const row = takeState(db, state, "google", now, binding);
  if (!code || typeof code !== "string") throw badRequest("Missing authorization code");
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.google.oauthClientId,
      client_secret: config.google.oauthClientSecret,
      redirect_uri: config.google.signInRedirectUri,
      grant_type: "authorization_code",
      code_verifier: decryptString(row.code_verifier_encrypted),
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const tokens = await res.json().catch(() => ({}));
  if (!res.ok || !tokens.access_token) throw new AppError(502, "oauth_failed", "Google did not accept the sign-in. Please try again.");
  const ui = await fetchImpl(USERINFO_URL, { headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(15_000) });
  const profile = await ui.json().catch(() => ({}));
  if (!ui.ok || !profile.sub) throw new AppError(502, "oauth_failed", "Could not read your Google profile. Please try again.");
  const result = signInWithProfile(db, { provider: "google", profile, now });
  return { ...result, method: "google", returnTo: row.return_to };
}

/** Mock callback (development): the test-account form posts an email and a name. */
export function completeMockSignIn(db, { state, email, name, binding, now = new Date() }) {
  if (googleSignInMode() !== "mock" || !mockSignInAllowed()) throw new AppError(403, "mock_disabled", "The test Google account is not available on this server.");
  const row = takeState(db, state, "google-mock", now, binding);
  const e = String(email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200) throw badRequest("Enter an email address");
  const profile = { sub: `mock:${e}`, email: e, email_verified: true, name: String(name ?? "").trim().slice(0, 120) || e.split("@")[0] };
  return { ...signInWithProfile(db, { provider: "google-mock", profile, now }), method: "google_mock", returnTo: row.return_to };
}

/**
 * Find or create the caregiver for a verified OIDC profile.
 * Order: existing identity (provider, sub) -> existing account with the same verified email (linked) -> new account.
 */
export function signInWithProfile(db, { provider, profile, now = new Date() }) {
  if (profile.email_verified !== true && profile.email_verified !== "true")
    throw new AppError(403, "email_not_verified", "Your Google account's email address is not verified. Verify it with Google, then try again.");
  const sub = String(profile.sub ?? "");
  const email = String(profile.email ?? "").trim().toLowerCase();
  if (!sub || !email) throw new AppError(502, "oauth_failed", "Google did not share an email address.");
  const at = now.toISOString();
  return transaction(db, () => {
    const identity = plain(db.prepare("SELECT * FROM oauth_identities WHERE provider = ? AND subject = ?").get(provider, sub));
    if (identity) {
      assertNotDisabled(db, identity.caregiver_id);
      // email_verified_at: the provider confirmed this email as verified at this sign-in.
      db.prepare("UPDATE oauth_identities SET last_login_at = ?, email = ?, email_verified_at = ? WHERE id = ?").run(at, email, at, identity.id);
      return { caregiverId: identity.caregiver_id, identityId: identity.id, created: false, linked: false };
    }
    const existing = plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(email));
    if (existing) assertNotDisabled(db, existing.id);
    const caregiverId = existing?.id ?? createCaregiver(db, { email, name: String(profile.name || profile.given_name || email.split("@")[0]).slice(0, 120), password: null });
    const identityId = newId();
    db.prepare("INSERT INTO oauth_identities(id, caregiver_id, provider, subject, email, created_at, last_login_at, email_verified_at) VALUES (?,?,?,?,?,?,?,?)").run(identityId, caregiverId, provider, sub, email, at, at, at);
    db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, details_json, created_at) VALUES (?,?,NULL,'caregiver',?,?,?)").run(
      newId(),
      caregiverId,
      existing ? "auth:google_linked" : "auth:google_account_created",
      JSON.stringify({ provider }),
      nowIso(),
    );
    return { caregiverId, identityId, created: !existing, linked: Boolean(existing) };
  });
}

function assertNotDisabled(db, caregiverId) {
  if (db.prepare("SELECT disabled_at FROM caregivers WHERE id = ?").get(caregiverId)?.disabled_at)
    throw new AppError(403, "account_disabled", DISABLED_MESSAGE);
}
