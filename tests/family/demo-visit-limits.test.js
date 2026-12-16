// Red-team finding 6: new sample families (no sign-in needed) are rate limited per address and per day.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { makeDemoVisitLimiter } from "../../server/routes/core.js";

afterEach(() => {
  delete process.env.SAATHI_DEMO_VISITS_PER_IP_PER_HOUR;
  delete process.env.SAATHI_DEMO_VISITS_PER_DAY;
  delete process.env.SAATHI_PRIVATE_DEMO;
});

test("the limiter allows a few per address per hour and caps the day", () => {
  process.env.SAATHI_DEMO_VISITS_PER_IP_PER_HOUR = "2";
  process.env.SAATHI_DEMO_VISITS_PER_DAY = "3";
  const l = makeDemoVisitLimiter();
  const t0 = Date.parse("2031-01-01T10:00:00Z");
  assert.equal(l.take("1.1.1.1", t0), 0);
  assert.equal(l.take("1.1.1.1", t0), 0);
  assert.ok(l.take("1.1.1.1", t0) > 0, "per address");
  assert.equal(l.take("2.2.2.2", t0), 0);
  assert.ok(l.take("3.3.3.3", t0) > 0, "per day");
  assert.equal(l.take("3.3.3.3", Date.parse("2031-01-02T10:00:00Z")), 0, "a new day");
});

test("POST /api/auth/login {demo} returns 429 past the per-address limit", async () => {
  process.env.SAATHI_PRIVATE_DEMO = "1";
  process.env.SAATHI_DEMO_VISITS_PER_IP_PER_HOUR = "1";
  const { app } = await setup({ patients: 0 });
  const go = () => app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { demo: "mom" } });
  assert.equal((await go()).statusCode, 200);
  const second = await go();
  assert.equal(second.statusCode, 429, second.body);
  assert.equal(second.json().error.code, "too_many_demo_visits");
});
