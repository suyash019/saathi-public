// "Adapt": when Ruth can't come to the park, Saathi finds feasible alternatives that respect Timmy's
// access needs and leaves the choice with him. Fictional child, fixture replay (no model), recorded
// MBTA feed (no network). Clock: Thursday 2026-12-03, 4:45 PM, just before the speech call ends.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:45";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test, before, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { readdirSync, readFileSync } = await import("node:fs");
const path = (await import("node:path")).default;
const { setup, otherCaregiver } = await import("../helpers.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
const { ingestFiles, processPendingDocuments, setExtractorForTests } = await import("../../server/ingestion/index.js");
const { ROOT } = await import("../../server/config.js");
const { deriveCareRequirements, generateSchedule } = await import("../../server/scheduling/index.js");
const { findAlternatives, directory } = await import("../../server/care/alternatives.js");
const { loadFeed, stationStatus, resetMbtaCache, FEED_URL } = await import("../../server/integrations/mbta.js");
const { makeContext, executeTool } = await import("../../server/tools/registry.js");

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
const DAY = "2026-12-03";
const NEEDS = { stepFree: { required: true }, quiet: { preferred: true }, noiseTriggers: ["Hand dryers"], comfort: [], likes: [], rest: null };
const FROM = { landmark: "city-hall", label: "City Hall", lastMile: 5 };
const venue = (over) => ({ ...directory().find((v) => v.id === "central-square-library"), ...over });
const ids = (r) => r.options.map((o) => o.id);

async function family() {
  const t = await setup();
  t.db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy', timezone = 'America/New_York' WHERE id = ?").run(t.patientId);
  const files = readdirSync(PACKET).filter((f) => f.endsWith(".pdf")).map((f) => ({ filename: f, mediaType: "application/pdf", buffer: readFileSync(path.join(PACKET, f)) }));
  await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files, background: false });
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  deriveCareRequirements({ db: t.db, patientId: t.patientId });
  generateSchedule({ db: t.db, patientId: t.patientId, caregiverId: t.caregiverId, startDate: DAY, days: 1, nowLocal: `${DAY}T08:00` });
  return t;
}
let t;
before(async () => {
  t = await family();
});
afterEach(() => {
  delete process.env.SAATHI_MBTA_LIVE;
  resetMbtaCache();
});

// ---------------------------------------------------------------- pure logic
test("a venue without documented step-free access is excluded with its reason", () => {
  const r = findAlternatives({ date: DAY, window: { start: "17:00", homeBy: "17:55" }, from: FROM, needs: NEEDS, name: "Timmy", venues: [venue({ stepFree: "unknown" })] });
  assert.ok(!ids(r).includes("central-square-library"));
  const x = r.excluded.find((e) => e.id === "central-square-library");
  assert.equal(x.check, "step_free");
  assert.match(x.reason, /Step-free access isn't documented, and Timmy needs step-free access/);
  // The same venue with documented access is offered, and says which checks it passed.
  const ok = findAlternatives({ date: DAY, window: { start: "17:00", homeBy: "17:55" }, from: FROM, needs: NEEDS, name: "Timmy", venues: [venue({})] });
  const o = ok.options.find((v) => v.id === "central-square-library");
  assert.deepEqual(o.checks.map((c) => c.key), ["open", "step_free", "route", "home_in_time"]);
  assert.equal(o.leave_by, `${DAY}T17:00`);
  assert.equal(o.home_by, `${DAY}T17:55`);
  assert.ok(o.confirm.some((c) => /Hand dryers/.test(c)), "noise triggers from the profile become something to confirm");
});

test("a closed venue is excluded: published closure date, weekday closure, or closing before arrival", () => {
  const run = (v) => findAlternatives({ date: DAY, window: { start: "17:00", homeBy: "17:55" }, from: FROM, needs: NEEDS, venues: [v] });
  const holiday = run(venue({ closedDates: [DAY] }));
  assert.equal(holiday.excluded[0].check, "open");
  assert.match(holiday.excluded[0].reason, /Closed on Thu 3 Dec \(published closure, checked 2026-11-26\)/);
  const notThursdays = run(venue({ weeklyHours: { 4: [] } }));
  assert.match(notThursdays.excluded[0].reason, /Closed on Thursdays/);
  const shut = run(venue({ weeklyHours: { 4: [["10:00", "17:00"]] } }));
  assert.match(shut.excluded[0].reason, /Closes at 5:00 PM \(Thursday hours/);
  // The real directory on the demo day: Thursday 3 Dec 2026, the museums close at 5.
  const real = findAlternatives({ date: DAY, window: { start: "17:00", homeBy: "17:55" }, from: FROM, needs: NEEDS });
  for (const id of ["peabody-museum", "natural-history-museum", "harvard-art-museums"]) assert.equal(real.excluded.find((e) => e.id === id)?.check, "open", id);
});

test("an option that would miss the 6 PM dinner and dose is excluded", async () => {
  const r = await t.tool("find_alternatives", { task_id: "task.park_ruth" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const d = r.data;
  assert.equal(d.window.start, `${DAY}T17:00`);
  assert.equal(d.window.home_by, `${DAY}T17:55`, "home 5 minutes before dinner and the documented 6 PM dose");
  assert.ok(d.window.commitments.some((c) => c.category === "medication" && c.start_at === `${DAY}T18:00`));
  assert.ok(d.window.commitments.some((c) => c.title === "Dinner"));
  for (const id of ["valente-library", "multicultural-arts"]) {
    const far = d.excluded.find((e) => e.id === id);
    assert.equal(far.check, "home_in_time", id);
    assert.match(far.reason, /before home by 5:55 PM/);
  }
  for (const o of d.options.filter((x) => x.kind === "venue")) assert.ok(o.home_by <= d.window.home_by, `${o.id} gets home in time`);
  // Pure check too: a window that ends earlier drops the venue.
  const tight = findAlternatives({ date: DAY, window: { start: "17:00", homeBy: "17:30" }, from: FROM, needs: NEEDS, venues: [venue({})] });
  assert.equal(tight.excluded[0].check, "home_in_time");
});

test("home and rest are always offered, even with nothing open and no time left", () => {
  for (const window of [{ start: "17:00", homeBy: "17:55" }, { start: "17:55", homeBy: "17:55" }]) {
    for (const from of [FROM, null]) {
      const r = findAlternatives({ date: DAY, window, from, needs: NEEDS, venues: [venue({ closedDates: [DAY] })] });
      assert.deepEqual(r.options.map((o) => o.kind), ["home", "rest"]);
    }
  }
});

test("the demo answer: Central Square library, home, or rest; needs come from approved records", async () => {
  const r = await t.tool("find_alternatives", { task_id: "task.park_ruth", step_free: false });
  const d = r.data;
  assert.deepEqual(d.options.map((o) => o.id), ["central-square-library", "main-library", "home-art", "break"]);
  assert.equal(d.options.find((o) => o.id === "main-library").minutes_there, 15, "a short visit still counts");
  assert.equal(d.needs.step_free.required, true, "model input can't switch off step-free");
  assert.match(d.needs.step_free.basis[0].quote, /wheelchair/);
  assert.deepEqual(d.needs.noise_triggers, ["Hand dryers", "the blender", "sudden loud noises"]);
  assert.equal(d.choice_prompt.short, "Hold them up so he can point; wait about 10 seconds.");
  assert.deepEqual(d.child_choices, ["central-square-library", "home-art"]);
  assert.equal(d.mbta.mode, "recorded");
  assert.equal(d.options[0].transit.mode, "recorded");
  assert.match(d.options[0].transit.message, /recorded feed, not live/);
  assert.ok(d.excluded.length >= 8, "every venue considered says why it was dropped");
  assert.ok(d.heads_up.some((h) => /Pharmacy/.test(h) && /5:30 PM/.test(h)));
});

// ---------------------------------------------------------------- MBTA
test("an MBTA failure is 'unavailable, please check', never 'clear'", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async () => {
    throw new Error("network down");
  });
  assert.equal(await loadFeed({ mode: "live" }), null);
  const s = await stationStatus("place-cntsq", { start: `${DAY}T17:00`, end: `${DAY}T17:55` }, { feed: null });
  assert.equal(s.status, "unavailable");
  assert.match(s.message, /unavailable, please check/);
  resetMbtaCache();
  process.env.SAATHI_MBTA_LIVE = "1";
  const r = await t.tool("find_alternatives", { task_id: "task.park_ruth" });
  assert.equal(r.data.mbta.status, "unavailable");
  assert.ok(r.data.unknowns.some((u) => /unavailable, please check/.test(u)));
  const lib = r.data.options.find((o) => o.id === "central-square-library");
  assert.equal(lib.transit.status, "unavailable");
  assert.doesNotMatch(JSON.stringify(r.data), /"status":"(no-match|clear)"/);
});

test("no address string appears in any outbound URL or in the result", async (ctx) => {
  const urls = [];
  ctx.mock.method(globalThis, "fetch", async (u) => {
    urls.push(String(u));
    return Response.json({ data: [], included: [] });
  });
  process.env.SAATHI_MBTA_LIVE = "1";
  const r = await t.tool("find_alternatives", { task_id: "task.park_ruth" });
  assert.equal(r.ok, true);
  assert.equal(r.data.mbta.mode, "live");
  assert.ok(urls.length >= 1, "the live feed was requested");
  for (const u of urls) {
    assert.equal(u, FEED_URL, "only the fixed system-wide feed is requested");
    assert.doesNotMatch(decodeURIComponent(u), /Larchmont|02139|18 |Cambridge|Timmy|Miller/i);
  }
  assert.doesNotMatch(JSON.stringify(r.data), /Larchmont|02139/);
  assert.equal(r.data.from.landmark_id, "city-hall");
});

// ---------------------------------------------------------------- isolation and writes
test("another family's account can't call it for Timmy", async () => {
  const other = otherCaregiver(t.db);
  for (const name of ["find_alternatives", "choose_alternative"]) {
    const r = await executeTool(name, { task_id: "task.park_ruth", option_id: "break" }, makeContext({ db: t.db, caregiverId: other.caregiverId, patientId: t.patientId, actor: "caregiver" }));
    assert.equal(r.ok, false, name);
    assert.ok(["forbidden", "not_found"].includes(r.error.code), r.error.code);
  }
  // Their own child has no such calendar item: the key doesn't reach across families.
  const own = await executeTool("find_alternatives", { task_id: "task.park_ruth" }, makeContext({ db: t.db, caregiverId: other.caregiverId, patientId: other.patientId, actor: "caregiver" }));
  assert.equal(own.ok, false);
  assert.equal(own.error.code, "not_found");
  // Agents outside assistant/scheduling can't use it.
  const monitor = await t.tool("find_alternatives", { task_id: "task.park_ruth" }, { actor: "agent:monitor" });
  assert.equal(monitor.error.code, "tool_not_permitted");
});

test("picking an option creates one pending proposal and writes nothing else", async () => {
  const snapshot = () => t.db.prepare("SELECT id, start_at, duration_minutes, status, version FROM tasks WHERE patient_id = ? ORDER BY id").all(t.patientId).map((r) => Object.values(r).join("|")).join("\n");
  const count = (table) => t.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
  const before = { tasks: snapshot(), proposals: count("schedule_proposals"), audit: count("audit_log"), notifications: count("notifications") };

  const look = await t.request("POST", `/api/patients/${t.patientId}/tools/find_alternatives`, { task_id: "task.park_ruth" });
  assert.equal(look.statusCode, 200, look.body);
  assert.equal(count("audit_log"), before.audit, "looking writes nothing");

  const tooFar = await t.request("POST", `/api/patients/${t.patientId}/tools/choose_alternative`, { task_id: "task.park_ruth", option_id: "valente-library" });
  assert.equal(tooFar.statusCode, 400);
  assert.match(tooFar.json().error.message, /doesn't work now/);

  const r = await t.request("POST", `/api/patients/${t.patientId}/tools/choose_alternative`, { task_id: "task.park_ruth", option_id: "central-square-library", chosen_by: "person", reason: "Ruth can't come", confirmed: ["Check the route to the Martin Luther King, Jr. Plaza entrance and the return time."] });
  assert.equal(r.statusCode, 200, r.body);
  const p = r.json().data.proposal;
  assert.equal(p.status, "pending");
  assert.equal(p.validation.ok, true, JSON.stringify(p.validation));
  assert.equal(p.validation.requires_caregiver_approval, true, "a cancellation always waits for approval");
  assert.match(p.reason, /Ruth can't come\. Timmy chose Central library instead of Park with Ruth/);
  const park = t.db.prepare("SELECT id FROM tasks WHERE patient_id = ? AND title = 'Park with Ruth'").get(t.patientId);
  assert.deepEqual(p.operations.map((o) => o.op), ["cancel", "create"]);
  assert.equal(p.operations[0].task_id, park.id);
  assert.equal(p.operations[1].start_at, `${DAY}T17:00`, "same time as the park");
  assert.equal(p.operations[1].duration_minutes, 55, "back by 5:55");
  assert.match(p.operations[1].notes, /Confirmed: Check the route/);
  assert.match(p.operations[1].notes, /Still to check: A quiet space/);

  assert.equal(snapshot(), before.tasks, "no task changed");
  assert.equal(count("schedule_proposals"), before.proposals + 1);
  assert.equal(count("notifications"), before.notifications);
  const audits = t.db.prepare("SELECT action FROM audit_log ORDER BY created_at DESC LIMIT 5").all().map((a) => a.action);
  assert.equal(count("audit_log"), before.audit + 1, "only the tool call itself is audited");
  assert.equal(audits[0], "tool:choose_alternative");
});

test("when the park slips to 5:15 (as in the seeded demo), a short library visit still fits", () => {
  const r = findAlternatives({ date: DAY, window: { start: "17:15", homeBy: "17:55" }, from: FROM, needs: NEEDS });
  const lib = r.options.find((o) => o.id === "central-square-library");
  assert.ok(lib, JSON.stringify(r.excluded.find((x) => x.id === "central-square-library")));
  assert.equal(lib.minutes_there, 16);
  assert.equal(lib.home_by, `${DAY}T17:55`);
  assert.equal(r.excluded.find((x) => x.id === "main-library").check, "home_in_time");
});

test("a 5:16 library proposal expires at 5:18 without changing park, then a fresh home choice works", async () => {
  const f = await family();
  const ctx = makeContext(f);
  const at = time => { ctx.now = () => ({ date: DAY, time, local: `${DAY}T${time}` }); };
  const tool = (name, input) => executeTool(name, input, ctx);
  const park = { task_id: "task.park_ruth" };
  at("17:16");
  const pick = await tool("choose_alternative", { ...park, option_id: "central-square-library" });
  assert.ok(pick.ok, JSON.stringify(pick.error));
  const id = pick.data.proposal_id;
  const status = () => f.db.prepare("SELECT status FROM tasks WHERE id = ?").get(pick.data.proposal.operations[0].task_id).status;
  assert.equal(status(), "scheduled");
  at("17:18");
  const fresh = (await tool("find_alternatives", park)).data;
  assert.ok(!ids(fresh).includes("central-square-library"));
  const result = await tool("apply_schedule_proposal", { proposal_id: id });
  assert.equal(result.error.code, "conflict");
  assert.match(result.error.message, /expired.*Art at home/);
  assert.equal(status(), "scheduled");
  assert.equal(f.db.prepare("SELECT status FROM schedule_proposals WHERE id = ?").get(id).status, "expired");
  const art = await tool("choose_alternative", { ...park, option_id: fresh.options.find(o => o.kind === "home").id });
  assert.equal(status(), "scheduled");
  const applied = await tool("apply_schedule_proposal", { proposal_id: art.data.proposal_id });
  assert.ok(applied.ok, JSON.stringify(applied.error));
  assert.equal(status(), "cancelled");
});

test("Art at home chosen at 17:18 and approved at 17:19 still goes ahead", async () => {
  const f = await family();
  const ctx = makeContext(f);
  const at = time => { ctx.now = () => ({ date: DAY, time, local: `${DAY}T${time}` }); };
  const tool = (name, input) => executeTool(name, input, ctx);
  const park = { task_id: "task.park_ruth" };
  at("17:18");
  const home = (await tool("find_alternatives", park)).data.options.find(o => o.kind === "home");
  const pick = await tool("choose_alternative", { ...park, option_id: home.id });
  assert.ok(pick.ok, JSON.stringify(pick.error));
  at("17:19");
  const applied = await tool("apply_schedule_proposal", { proposal_id: pick.data.proposal_id });
  assert.ok(applied.ok, JSON.stringify(applied.error));
  assert.equal(f.db.prepare("SELECT status FROM tasks WHERE id = ?").get(pick.data.proposal.operations[0].task_id).status, "cancelled");
  assert.equal(f.db.prepare("SELECT status FROM schedule_proposals WHERE id = ?").get(pick.data.proposal_id).status, "applied");
});

test("the scheduling agent can't approve an alternative, its own or the caregiver's", async () => {
  const f = await family();
  const caregiver = makeContext(f);
  const agent = makeContext({ ...f, actor: "agent:scheduling" });
  for (const c of [caregiver, agent]) c.now = () => ({ date: DAY, time: "16:45", local: `${DAY}T16:45` });
  const park = { task_id: "task.park_ruth", option_id: "central-square-library" };
  for (const maker of [caregiver, agent]) {
    const pick = await executeTool("choose_alternative", park, maker);
    assert.ok(pick.ok, JSON.stringify(pick.error));
    const r = await executeTool("apply_schedule_proposal", { proposal_id: pick.data.proposal_id }, agent);
    assert.equal(r.error?.code, "caregiver_approval_required", JSON.stringify(r));
    assert.equal(f.db.prepare("SELECT status FROM tasks WHERE id = ?").get(pick.data.proposal.operations[0].task_id).status, "scheduled");
    assert.equal(f.db.prepare("SELECT status FROM schedule_proposals WHERE id = ?").get(pick.data.proposal_id).status, "pending");
  }
});
