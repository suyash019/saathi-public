// Web push (VAPID) through the `web-push` package.
// Keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT. Without them, development keys
// are generated once and kept in DATA_DIR/secrets.json (like config.js devSecret). Push with
// development keys still reaches real browsers; set the env keys in production so subscriptions
// survive a new DATA_DIR. Subscriptions the push service reports gone (404/410) are deleted.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as webpushLib from "web-push";
import { config } from "../config.js";
import { newId, nowIso, badRequest } from "../lib/util.js";

const env = (k) => (process.env[k] ? process.env[k] : undefined);
const MAX_FAILURES = 5; // other errors: drop the subscription after this many consecutive failures
const MAX_SUBSCRIPTIONS = 10; // per member; the oldest go first
// Push payloads are encrypted into one record of at most 4078 bytes (web-push throws above it).
const MAX_TITLE = 120;
const MAX_BODY = 400;

// The push services browsers use (Chrome/Edge-on-Android/Opera/Samsung: FCM; Firefox: Mozilla autopush;
// Edge on Windows: WNS; Safari: Apple). Any other URL would let a member make the server POST wherever
// they like (SSRF), so it is refused when saved and never contacted.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

/** True for an https URL on a known push service (no credentials, default port). */
export function isPushEndpoint(endpoint) {
  let u;
  try {
    u = new URL(String(endpoint ?? ""));
  } catch {
    return false;
  }
  return u.protocol === "https:" && !u.username && !u.password && (u.port === "" || u.port === "443") && PUSH_HOSTS.some((h) => h.test(u.hostname));
}

let cached = null;
/** { publicKey, privateKey, subject, source: 'env'|'dev' } */
export function vapidKeys() {
  if (cached) return cached;
  // web-push needs a mailto: or https: URL; a bare address in the env var would fail every send.
  const raw = env("VAPID_SUBJECT") || "mailto:saathi-dev@example.com";
  const subject = /^(mailto|https):/i.test(raw) ? raw : raw.includes("@") ? `mailto:${raw.trim()}` : "mailto:saathi-dev@example.com";
  if (env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY")) {
    cached = { publicKey: env("VAPID_PUBLIC_KEY"), privateKey: env("VAPID_PRIVATE_KEY"), subject, source: "env" };
    return cached;
  }
  const file = path.join(config.dataDir, "secrets.json");
  let secrets = {};
  try {
    if (existsSync(file)) secrets = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    secrets = {};
  }
  if (!secrets.VAPID_PUBLIC_KEY || !secrets.VAPID_PRIVATE_KEY) {
    const k = webpushLib.generateVAPIDKeys();
    secrets.VAPID_PUBLIC_KEY = k.publicKey;
    secrets.VAPID_PRIVATE_KEY = k.privateKey;
    writeFileSync(file, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    console.warn(`[push] No VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY set; generated development keys in ${file}`);
  }
  cached = { publicKey: secrets.VAPID_PUBLIC_KEY, privateKey: secrets.VAPID_PRIVATE_KEY, subject, source: "dev" };
  return cached;
}

/** Test hook: forget the cached keys (after changing the VAPID_* environment). */
export function resetVapidKeys() {
  cached = null;
}

/** 'env' when VAPID keys come from the environment, else 'dev' (generated development keys). */
export const pushKeySource = () => vapidKeys().source;

/** Default sender: web-push's sendNotification. Tests inject their own. */
export const defaultPushSender = (subscription, payload, options) => webpushLib.sendNotification(subscription, payload, options);

export function saveSubscription(db, caregiverId, { endpoint, keys, userAgent = null }) {
  if (!isPushEndpoint(endpoint)) throw badRequest("That is not a browser push service address");
  const now = nowIso();
  db.prepare(
    `INSERT INTO push_subscriptions(id, caregiver_id, endpoint, p256dh, auth, user_agent, created_at, failed_count) VALUES (?,?,?,?,?,?,?,0)
     ON CONFLICT(endpoint) DO UPDATE SET caregiver_id = excluded.caregiver_id, p256dh = excluded.p256dh, auth = excluded.auth,
       user_agent = excluded.user_agent, failed_count = 0`,
  ).run(newId(), caregiverId, endpoint, keys.p256dh, keys.auth, userAgent ? String(userAgent).slice(0, 300) : null, now);
  // Bounded: every send loops over a member's devices.
  db.prepare(
    `DELETE FROM push_subscriptions WHERE caregiver_id = ? AND id NOT IN
       (SELECT id FROM push_subscriptions WHERE caregiver_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
  ).run(caregiverId, caregiverId, MAX_SUBSCRIPTIONS);
  return db.prepare("SELECT id FROM push_subscriptions WHERE endpoint = ?").get(endpoint).id;
}

export function deleteSubscription(db, caregiverId, endpoint) {
  return Number(db.prepare("DELETE FROM push_subscriptions WHERE caregiver_id = ? AND endpoint = ?").run(caregiverId, endpoint).changes);
}

export const subscriptionCount = (db, caregiverId) => db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(caregiverId).n;

const clipText = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The JSON push payload, always well under the 4 KB limit. url is an in-app path only. */
export function pushPayload({ title, body, url, tag } = {}) {
  const path = typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url.slice(0, 600) : "/";
  return JSON.stringify({ icon: "/icon.svg", title: clipText(title, MAX_TITLE), body: clipText(body, MAX_BODY), url: path, ...(tag ? { tag: clipText(tag, 64) } : {}) });
}

/**
 * Send one push message to every subscription of a caregiver.
 * @param {{ db:any, caregiverId:string, payload:{title:string, body:string, url:string, tag?:string}, sender?:Function, now?:Date, ttlSeconds?:number }} p
 * @returns {Promise<{ status:'sent'|'failed'|'skipped', reason?:string, sent:number, removed:number, failed:number }>}
 */
export async function sendPushToCaregiver({ db, caregiverId, payload, sender = defaultPushSender, now = new Date(), ttlSeconds = 6 * 3600 }) {
  const subs = db.prepare("SELECT id, endpoint, p256dh, auth, failed_count FROM push_subscriptions WHERE caregiver_id = ?").all(caregiverId);
  if (!subs.length) return { status: "skipped", reason: "no_subscription", sent: 0, removed: 0, failed: 0 };
  const keys = vapidKeys();
  // Bad VAPID keys fail every send: that is the server's fault, so report it and leave the devices alone
  // (counting it per device would delete every member's subscription after five alerts).
  try {
    webpushLib.getVapidHeaders("https://fcm.googleapis.com", keys.subject, keys.publicKey, keys.privateKey, "aes128gcm");
  } catch (e) {
    return { status: "failed", reason: clipText(`push is misconfigured on the server: ${e?.message ?? e}`, 160), sent: 0, removed: 0, failed: subs.length };
  }
  const body = pushPayload(payload);
  let sent = 0;
  let removed = 0;
  let failed = 0;
  let lastError = null;
  for (const s of subs) {
    // Rows saved before endpoints were checked: never contact them with the real sender.
    if (sender === defaultPushSender && !isPushEndpoint(s.endpoint)) {
      db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(s.id);
      removed++;
      failed++;
      continue;
    }
    try {
      await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
        vapidDetails: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        TTL: ttlSeconds,
        urgency: "normal",
        timeout: 15_000,
      });
      sent++;
      db.prepare("UPDATE push_subscriptions SET last_success_at = ?, failed_count = 0 WHERE id = ?").run(now.toISOString(), s.id);
    } catch (e) {
      const code = Number(e?.statusCode);
      // 429 and 5xx are the push service's problem, not the subscription's: never drop a device for them.
      const transient = code === 429 || code >= 500;
      if (code === 404 || code === 410 || (!transient && s.failed_count + 1 >= MAX_FAILURES)) {
        db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(s.id);
        removed++;
      } else if (!transient) {
        db.prepare("UPDATE push_subscriptions SET failed_count = failed_count + 1 WHERE id = ?").run(s.id);
      }
      failed++;
      lastError = code ? `push service ${code}` : String(e?.message ?? "push failed").slice(0, 160);
    }
  }
  if (sent) return { status: "sent", sent, removed, failed };
  return { status: "failed", reason: removed === subs.length ? "subscription_gone" : lastError ?? "push failed", sent, removed, failed };
}
