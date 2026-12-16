// Red-team finding 2: an invalid child timezone must be rejected, and a bad stored row must not stop the
// background jobs for every other family. Profiles per account are capped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, otherCaregiver } from "../helpers.js";
import { overdueTasksJob } from "../../server/jobs/jobs.js";
import { runTick } from "../../server/jobs/runner.js";
import { isValidTimeZone, localNow } from "../../server/lib/util.js";
import { insertTask, nyTime } from "./fixtures.js";

test("POST /api/patients rejects unknown and oversized timezones", async () => {
  const { request } = await setup();
  const bad = await request("POST", "/api/patients", { display_name: "x", timezone: "Not/AZone" });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error.message, /timezone/i);
  const huge = await request("POST", "/api/patients", { display_name: "x", timezone: "A".repeat(100_000) });
  assert.equal(huge.statusCode, 400);
  const ok = await request("POST", "/api/patients", { display_name: "x", timezone: "Europe/Oslo" });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().patient.timezone, "Europe/Oslo");
});

test("an account can add at most 5 child profiles", async () => {
  const { request } = await setup(); // already parent of one
  for (let i = 0; i < 4; i++) assert.equal((await request("POST", "/api/patients", { display_name: `Kid ${i}` })).statusCode, 200);
  const sixth = await request("POST", "/api/patients", { display_name: "Kid 6" });
  assert.equal(sixth.statusCode, 429);
  assert.equal(sixth.json().error.code, "too_many_profiles");
});

test("localNow falls back instead of throwing on a bad zone", () => {
  assert.equal(isValidTimeZone("Not/AZone"), false);
  assert.equal(isValidTimeZone("America/Chicago"), true);
  assert.doesNotThrow(() => localNow("Not/AZone"));
  assert.deepEqual(localNow("Not/AZone", new Date("2026-12-01T15:00:00Z")), localNow("America/New_York", new Date("2026-12-01T15:00:00Z")));
});

test("a corrupt timezone row doesn't stop jobs for other families", async () => {
  const { db, patientId } = await setup();
  const other = otherCaregiver(db);
  // Simulate a row stored before validation existed.
  db.prepare("UPDATE patients SET timezone = 'Not/AZone' WHERE id = ?").run(other.patientId);
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T08:00" });
  const r = await overdueTasksJob({ db, now: nyTime("2026-12-01T10:30") });
  assert.equal(r.created.length, 1);
  const logs = [];
  const log = { info: () => {}, warn: (m) => logs.push(m), error: (m) => logs.push(m), log: () => {} };
  const tick = await runTick({ db, now: nyTime("2026-12-01T10:30"), force: true, log });
  const failed = Object.entries(tick).filter(([, v]) => v?.status === "error" || v?.error);
  assert.deepEqual(failed, [], JSON.stringify(failed));
});
