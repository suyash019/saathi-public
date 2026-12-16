// In-memory request limits for /api: per IP and per account, with stricter limits for Ask Saathi,
// uploads, invites/sign-up, and filling an account with synthetic demo data. Every limit is an env
// setting; past one, a 429 with a plain message and Retry-After. In the test suite a limit applies only
// when its env setting is given explicitly.
import { slidingWindow } from "./rate-limit.js";
import { AppError } from "./util.js";
import { config } from "../config.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const limitOf = (key, fallback) => {
  const v = process.env[key];
  if (v !== undefined && v !== "" && Number(v) > 0) return Number(v);
  return config.isTest ? Infinity : fallback;
};

const ASK = /^\/api\/patients\/:[^/]+\/assistant\/messages$/;
const UPLOAD = /^\/api\/(?:patients\/:[^/]+\/documents|documents\/:[^/]+\/reprocess)$/;
const DEMO_DATA = /^\/api\/demo-data$/;
// Google speech is billed per character / per 15 s: a per-minute cap here, a daily one in the route.
const SPEECH = /^\/api\/speech\/(?:synthesize|transcribe)$/;
const INVITE = /^\/api\/(?:children\/:[^/]+\/invites|invites\/:[^/]+\/accept|auth\/google\/(?:start|callback|mock))$/;

export function requestLimiter() {
  // Writes (POST/PUT/PATCH/DELETE) are limited to 60/min; reads get a higher cap, because one page load
  // fires 15-25 GETs and a family demo runs two browsers from one address.
  const perIp = slidingWindow({ limit: limitOf("SAATHI_RATE_API_PER_MIN", 60), windowMs: MINUTE });
  const perAccount = slidingWindow({ limit: limitOf("SAATHI_RATE_API_PER_ACCOUNT_PER_MIN", 60), windowMs: MINUTE });
  const readsPerIp = slidingWindow({ limit: limitOf("SAATHI_RATE_API_READS_PER_MIN", 600), windowMs: MINUTE });
  const readsPerAccount = slidingWindow({ limit: limitOf("SAATHI_RATE_API_READS_PER_MIN", 600), windowMs: MINUTE });
  const ask = slidingWindow({ limit: limitOf("SAATHI_RATE_ASK_PER_MIN", 10), windowMs: MINUTE });
  const upload = slidingWindow({ limit: limitOf("SAATHI_RATE_UPLOADS_PER_MIN", 5), windowMs: MINUTE });
  const invite = slidingWindow({ limit: limitOf("SAATHI_RATE_INVITES_PER_HOUR", 20), windowMs: HOUR });
  // Building a synthetic child runs the document pipeline: a few per hour per account, a few more per connection.
  const demoData = slidingWindow({ limit: limitOf("SAATHI_RATE_DEMO_DATA_PER_HOUR", 5), windowMs: HOUR });
  const demoDataPerIp = slidingWindow({ limit: limitOf("SAATHI_RATE_DEMO_DATA_PER_IP_PER_HOUR", 15), windowMs: HOUR });
  const speech = slidingWindow({ limit: limitOf("SAATHI_RATE_SPEECH_PER_MIN", 15), windowMs: MINUTE });

  const refuse = (reply, r, message) => {
    reply.header("retry-after", String(r.retryAfterSec));
    throw new AppError(429, "slow_down", message);
  };
  return async (req, reply) => {
    const url = req.routeOptions?.url ?? req.url.split("?")[0];
    if (!url.startsWith("/api/") || url === "/api/health") return;
    const account = req.session?.caregiver_id ?? null;
    const read = ["GET", "HEAD", "OPTIONS"].includes(req.method);
    let r = (read ? readsPerIp : perIp).take(req.ip);
    if (!r.ok) refuse(reply, r, "Too many requests from this connection. Please wait a minute and try again.");
    if (account && !(r = (read ? readsPerAccount : perAccount).take(account)).ok) refuse(reply, r, "Too many requests from this account. Please wait a minute and try again.");
    if (req.method !== "POST") return;
    const who = account ?? req.ip;
    if (ASK.test(url) && !(r = ask.take(who)).ok) refuse(reply, r, "That's a lot of questions in a minute. Please wait a moment and ask again. If it's an emergency, call 911.");
    if (UPLOAD.test(url) && !(r = upload.take(who)).ok) refuse(reply, r, "Too many uploads in a minute. Please wait a moment and try again.");
    if (DEMO_DATA.test(url) && (!(r = demoData.take(who)).ok || !(r = demoDataPerIp.take(req.ip)).ok))
      refuse(reply, r, "The demo data was set up several times recently. Please try again later.");
    if (SPEECH.test(url) && !(r = speech.take(who)).ok) refuse(reply, r, "Too many voice requests in a minute. Please wait a moment and try again.");
    if (INVITE.test(url) && !(r = invite.take(`${req.ip}|${account ?? ""}`)).ok) refuse(reply, r, "Too many invitations or sign-ups for now. Please try again later.");
  };
}

/**
 * Bytes sent per key in a sliding window. check() says whether anything is left; charge() records bytes
 * as they go out. Charges within a minute share one entry, so a key holds at most ~60 entries an hour.
 */
export function byteWindow({ limit, windowMs, maxKeys = 10_000 }) {
  const used = new Map();
  const live = (key, now) => {
    const from = now - windowMs;
    const list = (used.get(key) ?? []).filter((e) => e.t > from);
    if (list.length) used.set(key, list);
    else used.delete(key);
    return list;
  };
  return {
    limit,
    windowMs,
    check(key, now = Date.now()) {
      const list = live(key, now);
      let total = list.reduce((n, e) => n + e.n, 0);
      if (total < limit) return { ok: true, remaining: limit - total };
      // Wait until enough of the oldest use has left the window.
      let k = 0;
      while (k < list.length && total >= limit) total -= list[k++].n;
      const freedAt = list[Math.max(0, k - 1)].t + windowMs;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((freedAt - now) / 1000)) };
    },
    charge(key, n, now = Date.now()) {
      if (!(n > 0)) return;
      const list = live(key, now);
      const last = list[list.length - 1];
      if (last && now - last.t < MINUTE) last.n += n;
      else list.push({ t: now, n });
      used.set(key, list);
      if (used.size > maxKeys) used.delete(used.keys().next().value);
    },
    reset() {
      used.clear();
    },
  };
}

/**
 * Per-connection limits for the public demo video (server/routes/media.js), on top of the /api limits:
 * requests per 10 minutes (a viewer's player makes a handful of range requests) and bytes per hour
 * (a few full downloads). Env: SAATHI_RATE_MEDIA_PER_10_MIN, SAATHI_RATE_MEDIA_BYTES_PER_HOUR.
 */
export function mediaLimits({ bytesPerHour }) {
  return {
    requests: slidingWindow({ limit: limitOf("SAATHI_RATE_MEDIA_PER_10_MIN", 30), windowMs: 10 * MINUTE }),
    bytes: byteWindow({ limit: limitOf("SAATHI_RATE_MEDIA_BYTES_PER_HOUR", bytesPerHour), windowMs: HOUR }),
  };
}
