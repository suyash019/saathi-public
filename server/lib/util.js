// Small shared helpers: ids, time, JSON, errors.
import { AsyncLocalStorage } from "node:async_hooks";
export const visitClock = new AsyncLocalStorage();
import { randomUUID } from "node:crypto";

export const newId = () => randomUUID();
export const nowIso = () => new Date().toISOString();

export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const notFound = (what = "Not found") => new AppError(404, "not_found", what);
export const forbidden = (what = "Forbidden") => new AppError(403, "forbidden", what);
export const badRequest = (what, details) => new AppError(400, "bad_request", what, details);
export const conflict = (what, details) => new AppError(409, "conflict", what, details);

export function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
export const toJson = (v) => (v === undefined || v === null ? null : JSON.stringify(v));

// ---- Time. Tasks and appointments store local wall-clock 'YYYY-MM-DDTHH:MM' in the patient's timezone.

/** Current local date/time parts in a timezone. */
// Sample clock for demos: SAATHI_DEMO_NOW=YYYY-MM-DDTHH:MM (in DEFAULT_TIMEZONE) starts the server's
// clock at that wall time and lets it run forward. The UI labels it "Sample clock". Never set in tests.
const BOOT = Date.now();
let demoOffset = null;
export function clockOffsetMs() {
  if (visitClock.getStore() != null) return visitClock.getStore();
  const demo = process.env.SAATHI_DEMO_NOW;
  if (!demo || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(demo)) return 0;
  if (demoOffset === null) {
    const real = localNow(process.env.DEFAULT_TIMEZONE || "America/New_York", new Date(BOOT));
    // Start at exactly HH:MM:00.000. localNow() drops seconds, so without the BOOT % 60s term the sample
    // clock started at HH:MM:SS (SS = the real seconds at boot) and could tick into the next minute within
    // a second of starting: a different, random amount on every run. (Time zones offset by whole minutes.)
    demoOffset = Date.parse(`${demo}:00Z`) - Date.parse(`${real.local}:00Z`) - (BOOT % 60_000);
  }
  return demoOffset;
}
export const sampleClock = () => clockOffsetMs() !== 0;

const validZones = new Map();
/** True for a time zone Intl accepts (e.g. "America/New_York"); short strings only. */
export function isValidTimeZone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  if (validZones.has(tz)) return validZones.get(tz);
  let ok = true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    ok = false;
  }
  if (validZones.size < 1000) validZones.set(tz, ok);
  return ok;
}

export function localNow(timeZone, at = new Date(Date.now() + clockOffsetMs())) {
  // A bad stored zone must never throw inside a background job loop (red-team finding 2).
  if (timeZone !== undefined && !isValidTimeZone(timeZone)) timeZone = "America/New_York";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  return { date, time, local: `${date}T${time}`, weekday: parts.weekday };
}

export const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
export const fromMinutes = (mins) => {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Add days to a 'YYYY-MM-DD' date (calendar arithmetic, timezone-free). */
export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** 0 = Sunday ... 6 = Saturday for a 'YYYY-MM-DD' date. */
export const dayOfWeek = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** Local 'YYYY-MM-DDTHH:MM' plus minutes (timezone-free wall clock arithmetic). */
export function addMinutesLocal(local, minutes) {
  const d = new Date(`${local}:00Z`);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}
export function diffMinutesLocal(a, b) {
  return Math.round((new Date(`${b}:00Z`) - new Date(`${a}:00Z`)) / 60000);
}

/** Text normalization used for deterministic quote matching. */
export function normalizeText(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/­/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
