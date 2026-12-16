// Email delivery through Gmail. Two live modes, chosen by environment:
//   gmail_oauth2  GMAIL_SMTP_USER (sender) + GMAIL_OAUTH_CLIENT_ID + GMAIL_OAUTH_CLIENT_SECRET +
//                 GMAIL_OAUTH_REFRESH_TOKEN. Sends through the Gmail REST API
//                 (users.messages.send), not SMTP: SMTP XOAUTH2 needs the full https://mail.google.com/
//                 scope, while the API accepts gmail.send / gmail.compose / gmail.modify / mail.google.com.
//                 The refresh token is exchanged for an access token at oauth2.googleapis.com/token
//                 (cached until shortly before expiry; one refresh + retry on 401).
//                 See scripts/gmail-refresh-token.js.
//   gmail_smtp    GMAIL_SMTP_USER + GMAIL_SMTP_APP_PASSWORD (a Google App Password; smtp.gmail.com:465, TLS).
// OAuth2 is used when all three OAuth values are set; otherwise the app password. Without either, the
// message is written to email_outbox with provider 'mock' and never leaves the machine. Every attempt
// (live or mock) is recorded in email_outbox. sendEmail never throws: failures are returned and recorded.
// The RFC 822 message is always built by nodemailer (stream transport for the Gmail API).
import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { config } from "../config.js";
import { newId } from "../lib/util.js";

// Deliberately strict: one address, no display name, no whitespace/CR/LF (header injection), no quotes.
export const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
// Reserved names (RFC 2606/6761): synthetic demo accounts use these; live mode does not try to send to them.
const RESERVED_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
const MAX_SUBJECT = 200;
const MAX_TEXT = 20_000;
const MAX_HTML = 60_000;
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const TOKEN_SKEW_MS = 120_000; // refresh this long before the access token expires

const hasOAuth = (e) => Boolean(e?.oauthClientId && e?.oauthClientSecret && e?.oauthRefreshToken);

/** 'gmail_oauth2' | 'gmail_smtp' | 'mock' for the given settings (default: config.email). */
export function emailMode(e = config.email) {
  if (!e?.user) return "mock";
  if (hasOAuth(e)) return "gmail_oauth2";
  if (e.appPassword) return "gmail_smtp";
  return "mock";
}

/** The From header: EMAIL_FROM, else `Saathi <GMAIL_SMTP_USER>`. */
export function emailFrom(e = config.email) {
  if (e?.from) return e.from;
  return e?.user ? `Saathi <${e.user}>` : "Saathi <no-reply@saathi.invalid>";
}

/** Status for the settings page and integrationStatus (never includes secrets). */
export function emailStatus(e = config.email) {
  const mode = emailMode(e);
  const out = { mode, live: mode !== "mock", from: mode === "mock" ? null : emailFrom(e) };
  if (mode === "mock" && e?.user) out.detail = "GMAIL_SMTP_USER is set but neither all three GMAIL_OAUTH_* values nor GMAIL_SMTP_APP_PASSWORD are";
  if (mode === "mock" && !e?.user && (e?.appPassword || e?.oauthClientId)) out.detail = "Gmail credentials found but no GMAIL_SMTP_USER (sender address)";
  return out;
}

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** Mask every email address in free text (provider errors, logs): j***@gmail.com. */
export const redactEmails = (s) => String(s ?? "").replace(EMAIL_IN_TEXT, (m) => maskEmail(m));

/** j***@gmail.com */
export function maskEmail(addr) {
  const s = String(addr ?? "");
  const at = s.lastIndexOf("@");
  if (at < 1) return "***";
  return `${s[0]}***${s.slice(at)}`;
}

/** nodemailer SMTP options for app-password mode (null otherwise; OAuth2 uses the Gmail API). */
export function transportOptions(e = config.email) {
  if (emailMode(e) !== "gmail_smtp") return null;
  return { host: "smtp.gmail.com", port: 465, secure: true, auth: { user: e.user, pass: e.appPassword } };
}

let cachedTransport = null;
function smtpTransport() {
  if (!cachedTransport) {
    const opts = transportOptions();
    if (!opts) return null;
    cachedTransport = nodemailer.createTransport({ ...opts, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000 });
  }
  return cachedTransport;
}

// ---------------------------------------------------------------- Gmail API (OAuth2)
class EmailError extends Error {}
const fail = (msg) => new EmailError(msg);

let tokenCache = null; // { key, token, expiresAt }
const tokenKey = (e) => createHash("sha256").update(`${e.oauthClientId}|${e.oauthRefreshToken}`).digest("hex");

/** Exchange the refresh token for an access token (cached). Throws EmailError with a clear message. */
export async function gmailAccessToken({ e = config.email, fetchImpl = globalThis.fetch, now = Date.now(), force = false } = {}) {
  const key = tokenKey(e);
  if (!force && tokenCache?.key === key && tokenCache.expiresAt - TOKEN_SKEW_MS > now) return tokenCache.token;
  let res;
  try {
    res = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: e.oauthClientId, client_secret: e.oauthClientSecret, refresh_token: e.oauthRefreshToken, grant_type: "refresh_token" }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw fail(`Could not reach Google: ${err?.name === "TimeoutError" ? "timed out" : err?.message ?? "network error"}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    tokenCache = null;
    const code = String(data.error ?? "");
    if (code === "invalid_grant") throw fail("Gmail OAuth: refresh token expired or revoked; regenerate it (node scripts/gmail-refresh-token.js)");
    if (code === "invalid_client" || code === "unauthorized_client") throw fail("Gmail OAuth: client ID or secret rejected; check GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET");
    if (code === "invalid_scope") throw fail("Gmail OAuth: token lacks a Gmail send scope; regenerate it with gmail.send");
    throw fail(`Gmail OAuth token refresh failed (${res.status}${code ? ` ${code}` : ""})`);
  }
  tokenCache = { key, token: data.access_token, expiresAt: now + Number(data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

function gmailApiError(status, data) {
  const err = data?.error ?? {};
  const reasons = [err.status, ...(err.details ?? []).map((d) => d?.reason), ...(err.errors ?? []).map((x) => x?.reason)].filter(Boolean).map(String);
  const msg = String(err.message ?? "");
  if (status === 403 && (reasons.some((r) => /insufficient|SCOPE/i.test(r)) || /insufficient.*(scope|permission)/i.test(msg)))
    return "Gmail API: token lacks a Gmail send scope (needs gmail.send); regenerate it with node scripts/gmail-refresh-token.js";
  if (status === 403 && (reasons.some((r) => /accessNotConfigured|SERVICE_DISABLED/i.test(r)) || /has not been used|is disabled/i.test(msg)))
    return "Gmail API is not enabled for this Google Cloud project; enable it in APIs & Services > Library";
  if (status === 401) return "Gmail API: access token rejected after refresh; regenerate the refresh token";
  if (status === 429) return "Gmail API: rate limit or daily sending limit reached; try later";
  if (status === 400) return `Gmail API rejected the message: ${msg.slice(0, 160) || "bad request"}`;
  return `Gmail API ${status}${reasons[0] ? ` (${reasons[0]})` : ""}: ${msg.slice(0, 160) || "request failed"}`;
}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Build the RFC 822 message with nodemailer (no network). */
export async function buildRawMessage(mail) {
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });
  const info = await t.sendMail(mail);
  return info.message; // Buffer
}

/** Send one message through the Gmail API: refresh token -> access token, POST {raw}, one retry on 401. */
export async function sendViaGmailApi(mail, { e = config.email, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const raw = b64url(await buildRawMessage(mail));
  const post = async (token) => {
    try {
      return await fetchImpl(GMAIL_SEND_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ raw }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw fail(`Could not reach the Gmail API: ${err?.name === "TimeoutError" ? "timed out" : err?.message ?? "network error"}`);
    }
  };
  let res = await post(await gmailAccessToken({ e, fetchImpl, now }));
  if (res.status === 401) {
    tokenCache = null;
    res = await post(await gmailAccessToken({ e, fetchImpl, now, force: true }));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) tokenCache = null;
    throw fail(gmailApiError(res.status, data));
  }
  return { messageId: data.id ?? null };
}

// ---------------------------------------------------------------- sending
// Error text that is safe to store and show: no credentials, single line, short.
function safeError(err) {
  let msg;
  if (err instanceof EmailError) msg = err.message;
  else {
    const code = err?.responseCode ? ` ${err.responseCode}` : err?.code ? ` ${err.code}` : "";
    msg = `Email${code}: ${String(err?.message ?? "send failed")}`;
    if (err?.responseCode === 535) msg = "Gmail SMTP 535: login rejected; check GMAIL_SMTP_USER and GMAIL_SMTP_APP_PASSWORD";
  }
  msg = msg.replace(/\s+/g, " ");
  const e = config.email ?? {};
  for (const secret of [e.appPassword, e.oauthClientSecret, e.oauthRefreshToken, tokenCache?.token]) if (secret) msg = msg.split(secret).join("[redacted]");
  // Tokens we no longer hold (a rejected access token) and recipients' addresses never reach logs or the UI.
  msg = redactEmails(msg).replace(/\b(Bearer\s+)\S+/gi, "$1[redacted]").replace(/\bya29\.[\w.-]+/g, "[redacted]");
  return msg.slice(0, 240);
}

/**
 * Send (or mock-send) one email and record it in email_outbox.
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync} p.db
 * @param {string|null} p.caregiverId
 * @param {string} p.to         one address
 * @param {string} p.subject
 * @param {string} p.text       plain-text body
 * @param {string} [p.html]     HTML body (callers must escape interpolated text)
 * @param {Date} [p.now]
 * @param {{ sendMail: Function }} [p.transport]  injectable nodemailer-compatible transport (tests)
 * @param {typeof fetch} [p.fetchImpl]            injectable fetch for the Gmail API mode (tests)
 * @returns {Promise<{ id:string, status:'sent'|'mocked'|'failed'|'skipped', provider:string, providerMessageId?:string|null, error?:string|null }>}
 */
export async function sendEmail({ db, caregiverId = null, to, subject, text, html = null, now = new Date(), transport = null, fetchImpl }) {
  const id = newId();
  const addr = String(to ?? "").trim();
  const subj = String(subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, MAX_SUBJECT);
  const bodyText = String(text ?? "").slice(0, MAX_TEXT);
  const bodyHtml = html ? String(html).slice(0, MAX_HTML) : null;
  const mode = emailMode();
  const provider = transport ? "custom" : mode;
  const record = (status, providerMessageId = null, error = null) => {
    try {
      db.prepare(
        "INSERT INTO email_outbox(id, caregiver_id, to_address, subject, body_text, body_html, provider, status, provider_message_id, error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      ).run(id, caregiverId, addr.slice(0, 320), subj, bodyText, bodyHtml, provider, status, providerMessageId, error, now.toISOString());
    } catch (e) {
      console.error("[email] could not record outbox row:", redactEmails(e?.message));
    }
    return { id, status, provider, providerMessageId, error };
  };
  if (!EMAIL_RE.test(addr) || addr.length > 254) return record("failed", null, "Invalid email address");
  if (!subj || !bodyText.trim()) return record("failed", null, "Empty message");

  if (provider === "mock") return record("mocked");
  if (!transport && RESERVED_DOMAIN.test(addr.split("@")[1])) return record("skipped", null, "Reserved example domain; not sent");

  const mail = { from: emailFrom(), to: addr, subject: subj, text: bodyText, ...(bodyHtml ? { html: bodyHtml } : {}) };
  try {
    if (transport || mode === "gmail_smtp") {
      const t = transport ?? smtpTransport();
      if (!t) return record("failed", null, "Email is not configured");
      const info = await t.sendMail(mail);
      if (Array.isArray(info?.rejected) && info.rejected.length > 0) return record("failed", info?.messageId ?? null, "Email: recipient rejected");
      return record("sent", info?.messageId ?? null);
    }
    const r = await sendViaGmailApi(mail, { fetchImpl: fetchImpl ?? globalThis.fetch, now: now.getTime() });
    return record("sent", r.messageId);
  } catch (err) {
    return record("failed", null, safeError(err));
  }
}

/** Test hook: forget the cached SMTP transport and access token (after changing config.email). */
export function resetEmailTransport() {
  cachedTransport = null;
  tokenCache = null;
}
