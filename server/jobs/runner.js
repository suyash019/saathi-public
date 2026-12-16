// Job runner: a setInterval tick (config.jobs.tickSeconds) that runs the deterministic jobs in
// server/jobs/jobs.js. Ticks never overlap (a slow tick makes the next one skip), each job is
// isolated (one failing job does not stop the others), and every run is recorded in job_runs.
// server/index.js calls startJobs({ db, app }) when JOBS_ENABLED is true.
import { config } from "../config.js";
import { nowIso, toJson } from "../lib/util.js";
import { JOBS } from "./jobs.js";
import { withoutModel } from "../llm/provider.js";

/** Should a throttled job run now? */
function due(db, name, everyMinutes, now) {
  if (!everyMinutes) return true;
  const row = db.prepare("SELECT last_run_at FROM job_runs WHERE job = ? AND scope_key = 'global'").get(name);
  return !row || now.getTime() - new Date(row.last_run_at).getTime() >= everyMinutes * 60_000 - 1000;
}

function record(db, name, status, details, now) {
  db.prepare(
    `INSERT INTO job_runs(job, scope_key, last_run_at, last_status, details_json) VALUES (?, 'global', ?, ?, ?)
     ON CONFLICT(job, scope_key) DO UPDATE SET last_run_at = excluded.last_run_at, last_status = excluded.last_status, details_json = excluded.details_json`,
  ).run(name, now.toISOString(), status, toJson(details));
}

/**
 * Run one tick of every due job with an injected clock.
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: Date, registry?: Record<string,{run:Function,everyMinutes:number}>, jobs?: string[], force?: boolean, log?: {error?:Function, warn?:Function}, deps?: object }} p
 * @returns {Promise<Record<string, {status:'ok'|'error'|'skipped', created?:number, error?:string}>>}
 */
export async function runTick({ db, now = new Date(), registry = JOBS, jobs = Object.keys(registry), force = false, log = console, deps = {} }) {
  const results = {};
  for (const name of jobs) {
    const job = registry[name];
    if (!job) continue;
    if (!force && !due(db, name, job.everyMinutes, now)) {
      results[name] = { status: "skipped" };
      continue;
    }
    try {
      // Background jobs never spend model credit unless JOBS_USE_MODEL=1: only Ask Saathi turns, which
      // have per-person and daily caps, may call a model. Briefings fall back to their own text.
      const r = process.env.JOBS_USE_MODEL === "1" ? await job.run({ db, now, ...deps }) : await withoutModel(() => job.run({ db, now, ...deps }));
      const created = r?.created?.length ?? 0;
      results[name] = { status: "ok", created };
      record(db, name, "ok", { created }, now);
    } catch (e) {
      results[name] = { status: "error", error: e?.message ?? String(e) };
      try {
        record(db, name, "error", { error: String(e?.message ?? e).slice(0, 300) }, now);
      } catch {
        /* the database itself may be the problem */
      }
      (log.error ?? console.error).call(log, `[jobs] ${name} failed: ${e?.stack ?? e}`);
    }
  }
  return results;
}

/**
 * Wrap an async tick function so concurrent invocations are skipped instead of overlapping.
 * @template T
 * @param {() => Promise<T>} fn
 */
export function createTicker(fn) {
  let running = false;
  const tick = async () => {
    if (running) return { skipped: true, reason: "previous tick still running" };
    running = true;
    try {
      return await fn();
    } finally {
      running = false;
    }
  };
  tick.isRunning = () => running;
  return tick;
}

/**
 * Start the background scheduler. Returns { tick, stop } (tick is guarded against overlap).
 * @param {{ db: import('node:sqlite').DatabaseSync, app?: import('fastify').FastifyInstance, tickSeconds?: number, clock?: () => Date }} p
 */
export function startJobs({ db, app = null, tickSeconds = config.jobs.tickSeconds, clock = () => new Date() }) {
  const log = app?.log ?? console;
  let stopped = false;
  const tick = createTicker(async () => {
    if (stopped) return { skipped: true, reason: "stopped" };
    try {
      return await runTick({ db, now: clock(), log });
    } catch (e) {
      log.error?.(`[jobs] tick failed: ${e?.stack ?? e}`);
      return { error: e?.message };
    }
  });
  const first = setTimeout(tick, 5_000);
  const timer = setInterval(tick, Math.max(5, Number(tickSeconds) || 60) * 1000);
  first.unref?.();
  timer.unref?.();
  const stop = () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(timer);
  };
  try {
    app?.addHook?.("onClose", async () => stop());
  } catch {
    /* app already started; callers can stop() explicitly */
  }
  db.prepare(
    `INSERT INTO job_runs(job, scope_key, last_run_at, last_status, details_json) VALUES ('runner', 'global', ?, 'ok', ?)
     ON CONFLICT(job, scope_key) DO UPDATE SET last_run_at = excluded.last_run_at, last_status = 'ok', details_json = excluded.details_json`,
  ).run(nowIso(), toJson({ started: true, tick_seconds: tickSeconds }));
  log.info?.(`[jobs] started (tick every ${tickSeconds}s): ${Object.keys(JOBS).join(", ")}`);
  return { tick, stop };
}

/** Last run of each job (Settings shows job health). */
export function jobStatus(db) {
  return db
    .prepare("SELECT job, last_run_at, last_status, details_json FROM job_runs WHERE scope_key = 'global' ORDER BY job")
    .all()
    .map((r) => ({ job: r.job, last_run_at: r.last_run_at, last_status: r.last_status, details: r.details_json ? JSON.parse(r.details_json) : null }));
}
