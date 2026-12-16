// YouTube Data API v3 search for general exercise tutorials.
// Privacy: only a generic exercise name is sent (query `${exercise_name} tutorial`), never patient data.
// Results are cached for 7 days in care_external_cache to save quota (a search costs 100 units).
// Without GOOGLE_API_KEY the function returns clearly labeled placeholder entries (no fabricated video IDs).
// A failed lookup is reported as unavailable, never as an empty "all clear".
import { config } from "../config.js";
import { normalizeText, parseJson, toJson } from "../lib/util.js";

const SEARCH_URL = "https://www.googleapis.com/youtube/v3/search";
const VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
export const CACHE_TTL_DAYS = 7;
const MAX_RESULTS = 5;

// Deterministic credibility heuristic based on the channel name only. It is a hint, not verification.
const KNOWN_HEALTHCARE_CHANNELS = [
  "mayo clinic",
  "cleveland clinic",
  "johns hopkins",
  "hospital for special surgery",
  "hss",
  "nhs",
  "kaiser permanente",
  "intermountain",
  "mass general",
  "stanford medicine",
  "ucla health",
  "ohio state",
  "university hospitals",
  "physiotutors",
  "e3 rehab",
  "bob & brad",
  "bob and brad",
  "askdoctorjo",
  "ask doctor jo",
  "[p]rehab",
  "the prehab guys",
  "american physical therapy association",
  "apta",
  "orthoinfo",
  "aaos",
  "versus arthritis",
  "arthritis foundation",
];
const HEALTHCARE_KEYWORDS = [
  "physical therapy",
  "physical therapist",
  "physiotherapy",
  "physiotherapist",
  "physio",
  "rehab",
  "rehabilitation",
  "orthopedic",
  "orthopaedic",
  "hospital",
  "clinic",
  "health system",
  "healthcare",
  "medical center",
  "medicine",
  "university",
  "sports medicine",
  "dpt",
];

export function channelCredibility(channelTitle) {
  const t = normalizeText(channelTitle);
  if (!t) return { credible_source: false, credibility_reason: null };
  const org = KNOWN_HEALTHCARE_CHANNELS.find((k) => t.includes(k));
  if (org) return { credible_source: true, credibility_reason: "Channel matches a known healthcare or physical therapy organization (name-based heuristic, not verified)." };
  const kw = HEALTHCARE_KEYWORDS.find((k) => new RegExp(`(^|[^a-z])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(t));
  if (kw) return { credible_source: true, credibility_reason: `Channel name suggests a healthcare source ("${kw}"); name-based heuristic, not verified.` };
  return { credible_source: false, credibility_reason: null };
}

/**
 * Reduce an exercise name to a generic search phrase: letters, digits, spaces and a few
 * punctuation marks, at most 80 characters, with any blocked terms (e.g. the patient's names) removed.
 */
export function sanitizeExerciseName(name, blockedTerms = []) {
  let s = String(name ?? "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s\-/'()]/gu, " ");
  for (const term of blockedTerms.filter((t) => t && t.length >= 3)) {
    s = s.replace(new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}('s)?\\b`, "gi"), " ");
  }
  s = s.replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return s;
}

export const tutorialQuery = (exerciseName) => `${exerciseName} tutorial`;

const decodeEntities = (s) =>
  String(s ?? "")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

function mockResults(exerciseName, query) {
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  return {
    mode: "mock",
    status: "mock",
    query,
    cached: false,
    label: "Sample placeholders: YouTube is not connected. Connect YouTube in Settings (GOOGLE_API_KEY) to see real tutorial videos.",
    results: Array.from({ length: 3 }, (_, i) => ({
      mock: true,
      title: `Connect YouTube in Settings to see tutorials for "${exerciseName}" (placeholder ${i + 1})`,
      channel: null,
      channel_id: null,
      video_id: null,
      link: null,
      thumbnail: null,
      embeddable: false,
      credible_source: false,
      credibility_reason: null,
      published_at: null,
    })),
    search_url: searchUrl,
  };
}

function readCache(db, key, nowIsoStr) {
  const row = db.prepare("SELECT results_json, fetched_at, expires_at FROM care_external_cache WHERE provider = 'youtube' AND query_key = ?").get(key);
  if (!row || row.expires_at <= nowIsoStr) return null;
  return { ...parseJson(row.results_json, {}), fetched_at: row.fetched_at, expires_at: row.expires_at };
}

function writeCache(db, key, payload, now) {
  const expires = new Date(now.getTime() + CACHE_TTL_DAYS * 86400_000).toISOString();
  db.prepare(
    `INSERT INTO care_external_cache(provider, query_key, results_json, fetched_at, expires_at) VALUES ('youtube', ?, ?, ?, ?)
     ON CONFLICT(provider, query_key) DO UPDATE SET results_json = excluded.results_json, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
  ).run(key, toJson(payload), now.toISOString(), expires);
  return expires;
}

/**
 * Search YouTube for `${exerciseName} tutorial` (top 5).
 * @returns {Promise<{mode:'live'|'mock', status:'ok'|'mock'|'unavailable', query:string, cached:boolean, results:object[], label?:string, message?:string}>}
 */
export async function searchExerciseTutorials({ db, exerciseName, apiKey = config.google.apiKey, fetchImpl = globalThis.fetch, now = new Date(), blockedTerms = [] }) {
  const name = sanitizeExerciseName(exerciseName, blockedTerms);
  if (!name) return { mode: apiKey ? "live" : "mock", status: "unavailable", query: "", cached: false, results: [], message: "No exercise name to search for." };
  const query = tutorialQuery(name);
  if (!apiKey) return mockResults(name, query);

  const key = normalizeText(query);
  const cached = readCache(db, key, now.toISOString());
  if (cached) return { mode: "live", status: "ok", query, cached: true, results: cached.results ?? [], fetched_at: cached.fetched_at, expires_at: cached.expires_at };

  try {
    const params = new URLSearchParams({ part: "snippet", type: "video", maxResults: String(MAX_RESULTS), q: query, safeSearch: "strict", relevanceLanguage: "en", key: apiKey });
    const res = await fetchImpl(`${SEARCH_URL}?${params}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`YouTube search HTTP ${res.status}`);
    const data = await res.json();
    const items = (data.items ?? []).filter((it) => it?.id?.videoId).slice(0, MAX_RESULTS);
    const embeddable = new Map();
    if (items.length) {
      try {
        const vp = new URLSearchParams({ part: "status", id: items.map((it) => it.id.videoId).join(","), key: apiKey });
        const vr = await fetchImpl(`${VIDEOS_URL}?${vp}`, { signal: AbortSignal.timeout(8000) });
        if (vr.ok) for (const v of (await vr.json()).items ?? []) embeddable.set(v.id, Boolean(v.status?.embeddable));
      } catch {
        // Embeddable status unknown: show as a link only.
      }
    }
    const results = items.map((it) => {
      const sn = it.snippet ?? {};
      const videoId = it.id.videoId;
      return {
        mock: false,
        title: decodeEntities(sn.title),
        channel: decodeEntities(sn.channelTitle),
        channel_id: sn.channelId ?? null,
        video_id: videoId,
        link: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        thumbnail: sn.thumbnails?.medium?.url ?? sn.thumbnails?.default?.url ?? null,
        embeddable: embeddable.get(videoId) ?? false,
        published_at: sn.publishedAt ?? null,
        ...channelCredibility(sn.channelTitle),
      };
    });
    // Prefer credible healthcare channels; keep YouTube's order otherwise (stable sort).
    results.sort((a, b) => Number(b.credible_source) - Number(a.credible_source));
    const expires = writeCache(db, key, { results }, now);
    return { mode: "live", status: "ok", query, cached: false, results, fetched_at: now.toISOString(), expires_at: expires };
  } catch (e) {
    return { mode: "live", status: "unavailable", query, cached: false, results: [], message: "YouTube tutorial search is unavailable right now. Please check again later." };
  }
}
