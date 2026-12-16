// When an outing falls through: feasible alternatives that respect the person's access needs and leave
// the choice with them. Pure and deterministic, ported from legacy/src/domain.js `shortlist` and
// legacy/src/routes.js: no model, no network, no database. The tool layer (server/tools/family.js)
// derives the needs from approved records and adds live transit status.
//
// Every option says which checks it passed and what the caregiver still has to confirm; every venue
// that was considered and dropped says why in plain words. A home activity and "rest / take a break"
// are always offered, so saying no to every outing is always possible.
//
// Times are local wall-clock 'HH:MM' on `date`. Travel comes from a precomputed walking table between
// public landmarks (OSRM foot profile). A home is never routed: it is represented by the nearest
// mapped public landmark plus a stated allowance for the last stretch.
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";

const read = (name) => JSON.parse(readFileSync(path.join(ROOT, "fixtures", "venues", name), "utf8"));
const VENUES = read("cambridge.json");
const TABLE = read("walking-times.json");
export const LANDMARKS = read("landmarks.json").map(({ id, label }) => ({ id, label }));
export const LANDMARK_IDS = LANDMARKS.map((l) => l.id);
export const ROUTE_SOURCE = { name: "OpenStreetMap foot routing (OSRM), precomputed table", retrieved: TABLE.retrieved.slice(0, 10) };
const INDEX = new Map(TABLE.ids.map((id, i) => [id, i]));

/** The venue directory (copied with each venue's checkedOn date). */
export const directory = () => VENUES.venues;

// Public landmark nearest each Cambridge ZIP area. Only the landmark id leaves this module; the
// address and ZIP never do, and nothing is geocoded.
const ZIP_LANDMARK = { "02138": "main-library", "02139": "city-hall", "02141": "valente-library", "02142": "broad-discovery" };
export function landmarkForZip(zip) {
  const id = ZIP_LANDMARK[String(zip || "").slice(0, 5)];
  return id ? LANDMARKS.find((l) => l.id === id) : null;
}

export function walkingMinutes(from, to) {
  if (!INDEX.has(from) || !INDEX.has(to)) return null;
  const seconds = TABLE.seconds[INDEX.get(from)]?.[INDEX.get(to)];
  return Number.isFinite(seconds) ? Math.ceil(seconds / 60) : null;
}

export const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const toHHMM = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** 17:55 -> "5:55 PM" */
export function say(m) {
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Weekday of a calendar date, independent of the server's timezone. */
export const weekdayOf = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
const dayLabel = (date) => `${DAYS[weekdayOf(date)].slice(0, 3)} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
const hoursText = (intervals) => (intervals.length ? intervals.map(([a, b]) => `${say(toMin(a))}–${say(toMin(b))}`).join(", ") : "closed");

const EMOJI = { library: "📚", museum: "🏛️", art: "🎨", performance: "🎭", science: "🔬", playground: "🛝", home: "🖍️", rest: "🛏️" };
function emojiFor(v) {
  if (v.id === "break") return EMOJI.rest;
  if (v.setting === "home") return EMOJI.home;
  if (/library/.test(v.id)) return EMOJI.library;
  if (/playground/.test(v.id)) return EMOJI.playground;
  if (v.interests?.includes("performance")) return EMOJI.performance;
  if (/art/.test(v.id)) return EMOJI.art;
  if (v.interests?.includes("science") && !/natural-history/.test(v.id)) return EMOJI.science;
  return EMOJI.museum;
}

const source = (v) => ({ title: v.sourceTitle, url: v.sourceUrl, hours_url: v.hoursUrl ?? null, checked_on: v.checkedOn });

/**
 * @param {object} p
 * @param {string} p.date                    'YYYY-MM-DD'
 * @param {{start:string, homeBy:string}} p.window  local 'HH:MM'; homeBy is the hard return time
 * @param {{landmark:string, label:string, lastMile:number}|null} p.from  start/home landmark
 * @param {object} p.needs  { stepFree:{required}, quiet:{preferred}, noiseTriggers:string[], comfort:string[], likes:string[], rest:string|null }
 * @param {string} [p.name]                  the person's first name, for plain reasons
 * @param {number} [p.minMinutes=15]         shortest visit worth the trip
 * @param {object[]} [p.venues]              directory override (tests)
 * @returns {{options:object[], excluded:object[], unknowns:string[]}}
 */
export function findAlternatives({ date, window, from, needs, name = "They", minMinutes = 15, venues = directory() }) {
  const start = toMin(window.start);
  const homeBy = toMin(window.homeBy);
  const weekday = String(weekdayOf(date));
  const options = [];
  const excluded = [];
  const unknowns = [];
  const stepFree = Boolean(needs.stepFree?.required);
  const quiet = Boolean(needs.quiet?.preferred);
  const lastMile = from?.lastMile ?? 0;
  const listed = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0]);
  const noiseConfirm = needs.noiseTriggers?.length
    ? [`${listed(needs.noiseTriggers)} can upset ${name} (from the profile). Ask where the quieter area is${needs.noiseTriggers.some((t) => /dryer/i.test(t)) ? " and avoid restrooms with hand dryers" : ""}.`.replace(/^./, (c) => c.toUpperCase())]
    : [];
  const comfortConfirm = needs.comfort?.length ? [`Take what helps ${name} calm down. From the profile: "${needs.comfort[0]}"`] : [];
  const homeAt = (m) => `${date}T${toHHMM(m)}`;
  const tooFar = (v, out, ret, left) =>
    `${out} min there and ${ret} min back leaves ${left ? `only ${left} min` : "no time"} to spend there before home by ${say(homeBy)} (at least ${minMinutes} min needed).`;

  if (homeBy - start <= 0) unknowns.push(`There is no time left before ${say(homeBy)}, so only staying home or resting is possible.`);
  if (from) {
    unknowns.push(
      `Travel starts from ${from.label}, the nearest mapped public landmark to home; ${lastMile} min each way is allowed for the stretch between home and there (an estimate, change it if you know better).`,
    );
    unknowns.push(`Walking/rolling times come from ${ROUTE_SOURCE.name}, retrieved ${ROUTE_SOURCE.retrieved}; they don't know about kerbs, works or a slow pace today.`);
  } else unknowns.push("Home isn't mapped to a public landmark, so travel times can't be checked. Only home and rest are offered; enter a starting landmark to check outings.");
  unknowns.push("Weather and daylight are not checked.");

  for (const v of venues) {
    if (v.setting !== "venue") continue;
    const base = { id: v.id, title: v.title, short_label: v.shortLabel };
    const drop = (check, reason) => excluded.push({ ...base, check, reason, source: source(v) });
    const special = v.specialHours?.[date];
    const regular = v.weeklyHours?.[weekday];
    const intervals = special ?? regular;
    if ((v.closedDates || []).includes(date)) {
      drop("open", `Closed on ${dayLabel(date)} (published closure, checked ${v.checkedOn}).`);
      continue;
    }
    if (stepFree && v.stepFree !== "documented") {
      drop("step_free", `Step-free access isn't documented, and ${name} needs step-free access.`);
      continue;
    }
    if (intervals && !intervals.length) {
      drop("open", `Closed on ${DAYS[weekdayOf(date)]}s (published hours, checked ${v.checkedOn}).`);
      continue;
    }
    const outward = from ? walkingMinutes(from.landmark, v.id) : null;
    const back = from ? walkingMinutes(v.id, from.landmark) : null;
    if (outward === null || back === null) {
      drop("route", from ? `No walking/rolling estimate from ${from.label}, so getting home by ${say(homeBy)} can't be checked.` : "Home isn't mapped, so the trip can't be checked.");
      continue;
    }
    const out = outward + lastMile;
    const ret = back + lastMile;
    const arrive = start + out;
    const mustLeave = homeBy - ret;
    let from_ = arrive;
    let until = mustLeave;
    let wait = 0;
    if (intervals) {
      const slot = intervals
        .map(([a, b]) => ({ open: toMin(a), close: toMin(b) }))
        .map((s) => ({ ...s, arrival: Math.max(arrive, s.open), lastEntry: s.close - (v.lastAdmissionBeforeClose ?? 0) }))
        .find((s) => s.arrival <= s.lastEntry && Math.min(s.close, mustLeave) - s.arrival >= minMinutes);
      if (!slot) {
        const closesEarly = intervals.every(([, b]) => toMin(b) - (v.lastAdmissionBeforeClose ?? 0) < arrive + minMinutes);
        if (closesEarly) {
          const last = intervals.at(-1);
          drop(
            "open",
            `Closes at ${say(toMin(last[1]))} (${special ? `special hours ${dayLabel(date)}` : `${DAYS[weekdayOf(date)]} hours`} ${hoursText(intervals)}${v.lastAdmissionBeforeClose ? `, last entry ${v.lastAdmissionBeforeClose} min before close` : ""}); you'd arrive about ${say(arrive)}.`,
          );
        } else drop("home_in_time", tooFar(v, out, ret, Math.max(0, Math.min(...intervals.map(([, b]) => toMin(b)), mustLeave) - arrive)));
        continue;
      }
      wait = slot.arrival - arrive;
      from_ = slot.arrival;
      until = Math.min(slot.close, mustLeave);
    } else if (mustLeave - arrive < minMinutes) {
      drop("home_in_time", tooFar(v, out, ret, Math.max(0, mustLeave - arrive)));
      continue;
    }
    const checks = [
      intervals
        ? { key: "open", label: "Open", detail: `${special ? `Special hours ${dayLabel(date)}` : `${DAYS[weekdayOf(date)]} hours`}: ${hoursText(intervals)}; no closure listed for ${dayLabel(date)} (checked ${v.checkedOn}).` }
        : null,
      stepFree ? { key: "step_free", label: "Step-free", detail: v.access } : null,
      { key: "route", label: "Close enough", detail: `${outward} min each way from ${from.label}, plus ${lastMile} min to and from home.` },
      { key: "home_in_time", label: "Home in time", detail: `Leave ${say(start)}, arrive about ${say(from_)}, leave by ${say(until)}, home by ${say(until + ret)} (needed by ${say(homeBy)}).` },
    ].filter(Boolean);
    const confirm = [
      ...(intervals ? [] : ["Opening hours aren't published: confirm it's open and something is on before going."]),
      ...(v.confirm || []),
      ...(quiet && v.quiet !== "documented" ? ["A quiet space isn't documented here; ask staff for the quietest area."] : []),
      ...noiseConfirm,
      ...comfortConfirm,
    ];
    const liked = (needs.likes || []).filter((l) => v.interests?.some((i) => l.toLowerCase().includes(i)));
    options.push({
      id: v.id,
      kind: "venue",
      title: v.title,
      short_label: v.shortLabel,
      emoji: emojiFor(v),
      description: v.description,
      access: v.access,
      environment: v.environment ?? null,
      station_id: v.stationId ?? null,
      leave_by: homeAt(start),
      arrive_at: homeAt(from_),
      leave_venue_by: homeAt(until),
      home_by: homeAt(until + ret),
      minutes_there: until - from_,
      wait_minutes: wait,
      travel: { outward_minutes: out, return_minutes: ret, mapped_outward: outward, mapped_return: back, last_mile_minutes: lastMile, mode: "walking/rolling", source: ROUTE_SOURCE },
      checks,
      confirm,
      source: source(v),
      fit: { score: (liked.length ? 1 : 0) + (v.quiet === "documented" ? 1 : 0), reasons: liked.map((l) => `Family note: likes ${l}`) },
    });
  }
  options.sort((a, b) => b.fit.score - a.fit.score || a.travel.outward_minutes + a.travel.return_minutes - (b.travel.outward_minutes + b.travel.return_minutes));
  if (quiet && !venues.some((v) => v.setting === "venue" && v.quiet === "documented" && options.some((o) => o.id === v.id)))
    unknowns.push("None of the offered places documents a quiet room.");

  // Always: one home activity and the right to say no to both.
  const home = venues.find((v) => v.setting === "home") ?? { id: "home-art", title: "Make art at home", shortLabel: "Art at home", description: "Pick a familiar activity together.", confirm: [] };
  const homeMinutes = Math.max(0, homeBy - start);
  options.push({
    id: home.id,
    kind: "home",
    title: home.title,
    short_label: home.shortLabel,
    emoji: emojiFor({ ...home, setting: "home" }),
    description: home.description,
    access: home.access ?? null,
    leave_by: null,
    arrive_at: homeAt(start),
    leave_venue_by: null,
    home_by: null,
    minutes_there: homeMinutes,
    wait_minutes: 0,
    travel: null,
    checks: [
      { key: "home_in_time", label: "Already home", detail: `No travel; dinner and the evening plan stay as they are.` },
      { key: "step_free", label: "Familiar setup", detail: "Familiar space and equipment; use the usual materials." },
    ],
    // Nothing to sign off at home: the child's own pick is the choice, and no travel or venue is involved.
    confirm: [],
    source: { title: home.sourceTitle ?? "Family choice", url: null, hours_url: null, checked_on: null },
    fit: { score: 0, reasons: [] },
  });
  const rest = venues.find((v) => v.id === "break") ?? { id: "break", title: "Take a break", shortLabel: "Take a break" };
  options.push({
    id: "break",
    kind: "rest",
    title: "Rest or take a break",
    short_label: "Rest",
    emoji: EMOJI.rest,
    description: needs.rest ? `Take a break. From the profile: "${needs.rest}"` : "Take a break if that’s what you want.",
    access: null,
    leave_by: null,
    arrive_at: homeAt(start),
    leave_venue_by: null,
    home_by: null,
    minutes_there: homeMinutes,
    wait_minutes: 0,
    travel: null,
    checks: [{ key: "choice", label: `${name} decides`, detail: "Saying no to both is always fine." }],
    confirm: [],
    source: { title: rest.sourceTitle ?? "Personal choice", url: null, hours_url: null, checked_on: null },
    fit: { score: 0, reasons: [] },
  });
  return { options, excluded, unknowns };
}
