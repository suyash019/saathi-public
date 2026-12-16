// An overnight-old host serves two fictional afternoons. Run the real jobs
// against an injected tick so this test never has to wait for a wall-clock hour.
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-04T01:35";
process.env.SAATHI_OFFLINE = "1";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const { default: assert } = await import("node:assert/strict");
const { setup } = await import("../helpers.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
const { clockOffsetMs, localNow } = await import("../../server/lib/util.js");
const { autoMarkMissed } = await import("../../server/scheduling/auto-missed.js");
const { upcomingRemindersJob, handoverNudgesJob, caregiverPatientPairs } = await import("../../server/jobs/jobs.js");
useTempDocumentsDir();

async function rehearsal() {
  const { db, app } = await setup({ patients: 0 });
  const call = async (url, payload, cookie) => {
    const headers = { "x-requested-with": "caregiver-app" };
    if (cookie) headers.cookie = cookie;
    const response = await app.inject({ method: payload ? "POST" : "GET", url, headers, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response;
  };
  const start = async (demo, previous, reset = false) => {
    const signIn = await call("/api/auth/login", { demo, reset }, previous?.cookie);
    const cookie = signIn.headers["set-cookie"].split(";")[0];
    const me = (await call("/api/auth/me", null, cookie)).json();
    assert.equal(me.private_demo, true);
    const pid = me.active_patient_id;
    const tool = async (name, args = {}) => (await call(`/api/patients/${pid}/tools/${name}`, args, cookie)).json().data;
    return { pid, cookie, tool, me };
  };
  const age = (visit, minutes) => db.prepare("UPDATE demo_visits SET started_at=? WHERE patient_id=?")
    .run(new Date(Date.now() - minutes * 60_000).toISOString(), visit.pid);
  const tick = (minutes = 0) => new Date(Date.now() + clockOffsetMs() + minutes * 60_000);
  return { db, start, age, tick };
}

test("a new visit on an overnight host starts Thursday, while returning roles keep their progress", async () => {
  const { db, start, age } = await rehearsal();
  assert.equal(localNow("America/New_York").date, "2026-12-04");
  const original = await start("mom");
  age(original, 40);
  const fresh = await start("grandma");
  assert.notEqual(original.pid, fresh.pid);
  const [later, initial] = await Promise.all([original.tool("get_shift"), fresh.tool("get_shift")]);
  assert.equal(initial.now, "2026-12-03T16:05");
  assert.equal(later.now, "2026-12-03T16:45");
  assert.ok(initial.notes.some(n => /swimming/i.test(n.item + n.details)));
  assert.ok(initial.next.some(t => t.title === "Park with Ruth"));
  const call = later.deadlines.find(t => t.title.includes("Pharmacy"));
  await original.tool("complete_task", { task_id: call.id });
  const grandma = await start("grandma", original);
  assert.equal(grandma.pid, original.pid);
  assert.equal((await grandma.tool("get_shift")).now, later.now);
  assert.ok((await grandma.tool("get_shift_summary")).done.some(t => t.id === call.id));
  assert.ok((await fresh.tool("get_shift")).deadlines.some(t => t.title.includes("Pharmacy")));
  const again = await start("grandma", grandma, true);
  assert.notEqual(again.pid, original.pid);
  assert.equal((await again.tool("get_shift")).now, initial.now);
  const active = caregiverPatientPairs(db);
  assert.ok(!active.some(p => p.patient_id === original.pid), "abandoned demos leave the job queue");
  assert.ok(active.some(p => p.patient_id === again.pid));
  assert.equal(localNow("America/New_York").date, "2026-12-04");
});

test("jobs follow each visit independently, including deadline nudges and the dinner reminder", async () => {
  const { db, start, age, tick } = await rehearsal();
  const early = await start("grandma");
  const later = await start("grandma");
  age(later, 105);
  const now = tick();
  const marked = autoMarkMissed({ db, now });
  const calls = marked.filter(t => t.title.includes("Maple Street"));
  assert.deepEqual(calls.map(t => t.patient_id), [later.pid]);
  const reminders = await upcomingRemindersJob({ db, now });
  const dinner = reminders.created.filter(n => n.kind === "medication_reminder");
  assert.ok(dinner.some(n => n.caregiver_id === later.me.caregiver.id));
  assert.ok(dinner.every(n => n.patient_id === later.pid));
  const nudges = await handoverNudgesJob({ db, now: tick(30) });
  const pharmacy = nudges.created.filter(n => n.title.includes("Pharmacy"));
  assert.ok(pharmacy.length > 0 && pharmacy.every(n => n.patient_id === early.pid));
  const duplicate = await handoverNudgesJob({ db, now: tick(30) });
  assert.equal(duplicate.created.filter(n => n.title.includes("Pharmacy")).length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM medication_events").get().n, 0);
});
