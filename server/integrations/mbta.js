// MBTA v3 accessibility alerts (elevator closures and access issues), ported from legacy/src/transit.js.
//
// One fixed, system-wide request: no API key, no station, no patient data and never an address in the
// URL. Station matching happens here, on the server, against the cached feed.
//
// Modes:
//   live      fetch with a 4 s timeout, a 750 KB size cap and a 5-minute cache.
//   recorded  a recorded feed in fixtures/venues/ (SAATHI_OFFLINE=1, or LLM_PROVIDER=mock unless
//             SAATHI_MBTA_LIVE=1), so tests and the demo never depend on the network. It is always
//             labelled as a recording, never as live.
// A failed or stale live lookup returns status 'unavailable' with "unavailable, please check". It never
// reports "no alerts" for a feed it could not read.
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";

export const STATIONS = Object.freeze({
  "place-harsq": "Harvard",
  "place-cntsq": "Central",
  "place-knncl": "Kendall/MIT",
  "place-lech": "Lechmere",
  "place-state": "State",
  "place-pktrm": "Park Street",
  "place-dwnxg": "Downtown Crossing",
  "place-north": "North Station",
  "place-sstat": "South Station",
});

const PARAMS = new URLSearchParams({
  "filter[activity]": "USING_WHEELCHAIR",
  "fields[alert]": "header,effect,active_period,informed_entity,updated_at,stops",
  include: "stops",
  "fields[stop]": "name,parent_station",
});
/** The only URL this module ever requests. */
export const FEED_URL = "https://api-v3.mbta.com/alerts?" + PARAMS;
const RECORDED_PATH = path.join(ROOT, "fixtures", "venues", "mbta-alerts-recorded.json");
const MAX_BYTES = 750_000;
const FRESH_MS = 5 * 60_000;
const RETRY_MS = 30_000;
const UNAVAILABLE = "MBTA accessibility alerts are unavailable, please check mbta.com before using the T.";

export function mbtaMode() {
  if (process.env.SAATHI_OFFLINE === "1") return "recorded";
  if (process.env.SAATHI_MBTA_LIVE === "1") return "live";
  if ((process.env.LLM_PROVIDER || "").toLowerCase() === "mock") return "recorded";
  return "live";
}

const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function localStamp(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.valueOf())) return null;
  const p = Object.fromEntries(eastern.formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function checkBody(body) {
  if (!body || !Array.isArray(body.data) || (!Array.isArray(body.included) && body.data.length) || body.links?.next) throw new Error("Incomplete feed.");
  return body;
}

async function readLive() {
  const response = await fetch(FEED_URL, { redirect: "error", signal: AbortSignal.timeout(4000), headers: { Accept: "application/vnd.api+json" } });
  if (!response.ok) throw new Error("Feed unavailable.");
  let count = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    count += chunk.length;
    if (count > MAX_BYTES) throw new Error("Feed exceeded its size budget.");
    chunks.push(chunk);
  }
  return { body: checkBody(JSON.parse(Buffer.concat(chunks).toString("utf8"))), at: new Date().toISOString() };
}

let recorded = null;
function readRecorded() {
  if (!recorded) {
    const file = JSON.parse(readFileSync(RECORDED_PATH, "utf8"));
    recorded = { body: checkBody(file.body), at: file.recordedAt };
  }
  return recorded;
}

let cache = null;
let refresh = null;
let retryAfter = 0;
/** Tests only: forget the live cache and back-off. */
export function resetMbtaCache() {
  cache = null;
  refresh = null;
  retryAfter = 0;
}

/** The feed, or null when it could not be read. { body, at, mode } */
export async function loadFeed({ mode = mbtaMode() } = {}) {
  if (mode === "recorded") {
    try {
      return { ...readRecorded(), mode };
    } catch {
      return null;
    }
  }
  const fresh = cache && Date.now() - Date.parse(cache.at) < FRESH_MS;
  if (!fresh && Date.now() >= retryAfter) {
    refresh ??= readLive()
      .then((x) => {
        cache = x;
      })
      .catch(() => {
        retryAfter = Date.now() + RETRY_MS;
      })
      .finally(() => {
        refresh = null;
      });
    await refresh;
  }
  if (!cache || Date.now() - Date.parse(cache.at) >= FRESH_MS) return null;
  return { ...cache, mode };
}

/** Alerts that name the station (or one of its platforms) and overlap the local window. */
export function matchAlerts(body, station, window) {
  const parents = new Map((body.included || []).filter((x) => x.type === "stop").map((x) => [x.id, x.relationships?.parent_station?.data?.id]));
  return body.data
    .filter((x) => {
      const attr = x.attributes || {};
      if (attr.effect !== "ELEVATOR_CLOSURE" && attr.effect !== "ACCESS_ISSUE") return false;
      const ids = [...(x.relationships?.stops?.data || []).map((v) => v.id), ...(attr.informed_entity || []).map((v) => v.stop)];
      if (!ids.some((id) => id === station || parents.get(id) === station)) return false;
      const periods = attr.active_period;
      return (
        !Array.isArray(periods) ||
        !periods.length ||
        periods.some((p) => (!p.start || !localStamp(p.start) || localStamp(p.start) < window.end) && (!p.end || !localStamp(p.end) || localStamp(p.end) > window.start))
      );
    })
    .map((x) => ({ id: String(x.id).slice(0, 60), header: String(x.attributes.header || "Published accessibility advisory").slice(0, 600) }));
}

/**
 * Accessibility status for one station over a local window { start, end } ('YYYY-MM-DDTHH:MM').
 * status: 'advisory' | 'no-match' | 'unavailable'. Never 'clear'.
 */
export async function stationStatus(station, window, { feed } = {}) {
  if (!Object.hasOwn(STATIONS, station)) return null;
  const info = { station_id: station, station: STATIONS[station], source_url: `https://www.mbta.com/stops/${station}` };
  const f = feed === undefined ? await loadFeed() : feed;
  if (!f) return { ...info, status: "unavailable", mode: mbtaMode(), checked_at: null, alerts: [], message: UNAVAILABLE };
  const alerts = matchAlerts(f.body, station, window);
  const label = f.mode === "recorded" ? " (recorded feed, not live)" : "";
  return {
    ...info,
    status: alerts.length ? "advisory" : "no-match",
    mode: f.mode,
    checked_at: f.at,
    alerts: alerts.slice(0, 6),
    message: alerts.length
      ? `A published elevator or access advisory at ${STATIONS[station]} overlaps this time${label}. Check the affected elevator before using the T.`
      : `No elevator closure or access advisory for ${STATIONS[station]} in the published feed for this time${label}. Confirm on the day.`,
  };
}

/** Feed-level status for the caregiver view: whether alerts could be read at all, and when. */
export function feedStatus(feed) {
  if (!feed) return { status: "unavailable", mode: mbtaMode(), checked_at: null, message: UNAVAILABLE };
  return {
    status: "read",
    mode: feed.mode,
    checked_at: feed.at,
    message: feed.mode === "recorded" ? `Recorded MBTA accessibility feed from ${feed.at.slice(0, 10)} (offline demo), not live.` : "Live MBTA accessibility feed.",
  };
}
