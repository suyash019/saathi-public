// Item 6: request limits. Each test sets a small limit through the env, then builds the app.
const { test, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { multipart } = await import("../documents/doc-helpers.js");

const KEYS = ["SAATHI_RATE_API_READS_PER_MIN", "SAATHI_RATE_API_PER_MIN", "SAATHI_RATE_API_PER_ACCOUNT_PER_MIN", "SAATHI_RATE_ASK_PER_MIN", "SAATHI_RATE_UPLOADS_PER_MIN", "SAATHI_RATE_INVITES_PER_HOUR"];
afterEach(() => KEYS.forEach((k) => delete process.env[k]));
const withLimits = async (vars) => (Object.assign(process.env, vars), setup());
const slowedDown = (r) => {
  assert.equal(r.statusCode, 429, r.body);
  assert.ok(Number(r.headers["retry-after"]) >= 1, "Retry-After is set");
  assert.doesNotMatch(r.body, /at .*\.js:\d+/, "no stack trace");
};

test("per IP: past the read limit a connection gets 429 with Retry-After", async () => {
  const t = await withLimits({ SAATHI_RATE_API_READS_PER_MIN: "3" });
  for (let i = 0; i < 3; i++) assert.notEqual((await t.request("GET", "/api/patients")).statusCode, 429);
  slowedDown(await t.request("GET", "/api/patients"));
  // Another visitor at another address is unaffected (signed out, so a 401, not a 429).
  const other = await t.app.inject({ method: "GET", url: "/api/patients", remoteAddress: "10.0.0.9" });
  assert.equal(other.statusCode, 401);
});

test("writes: 60/min per IP and per account; the same account from many addresses is limited too", async () => {
  const t = await withLimits({ SAATHI_RATE_API_PER_ACCOUNT_PER_MIN: "3" });
  const from = (ip) => t.app.inject({ method: "POST", url: `/api/patients/${t.patientId}/assistant/reset`, remoteAddress: ip, payload: {}, headers: { cookie: t.cookie, "x-requested-with": "caregiver-app" } });
  for (const ip of ["10.0.0.1", "10.0.0.2", "10.0.0.3"]) assert.notEqual((await from(ip)).statusCode, 429);
  slowedDown(await from("10.0.0.4"));
});

test("Ask Saathi: 10 questions a minute per person (here 2)", async () => {
  const t = await withLimits({ SAATHI_RATE_ASK_PER_MIN: "2" });
  const ask = () => t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "What's next?", mode: "text" });
  assert.equal((await ask()).statusCode, 200);
  assert.equal((await ask()).statusCode, 200);
  const third = await ask();
  slowedDown(third);
  assert.match(third.json().error.message, /questions in a minute/);
});

test("uploads are limited per person", async () => {
  const t = await withLimits({ SAATHI_RATE_UPLOADS_PER_MIN: "1" });
  const up = (name) => {
    const mp = multipart([{ filename: name, type: "text/plain", buffer: Buffer.from(`note ${name} with some text`) }]);
    return t.request("POST", `/api/patients/${t.patientId}/documents`, mp.payload, mp.headers);
  };
  assert.equal((await up("a.txt")).statusCode, 202);
  slowedDown(await up("b.txt"));
});

test("invites are limited", async () => {
  const t = await withLimits({ SAATHI_RATE_INVITES_PER_HOUR: "1" });
  t.db.prepare("UPDATE caregiver_patients SET role = 'parent' WHERE caregiver_id = ?").run(t.caregiverId);
  const invite = () => t.request("POST", `/api/children/${t.patientId}/invites`, { role: "family_caregiver", relationship: "Grandma" });
  assert.notEqual((await invite()).statusCode, 429);
  slowedDown(await invite());
});

test("sign-in: 5 failed attempts per account and address, then 429 for 15 minutes", async () => {
  const t = await setup();
  const bad = () => t.app.inject({ method: "POST", url: "/api/auth/login", remoteAddress: "10.1.1.1", headers: { "x-requested-with": "caregiver-app" }, payload: { email: t.email, password: "wrong-password" } });
  for (let i = 0; i < 5; i++) assert.equal((await bad()).statusCode, 401);
  const sixth = await bad();
  assert.equal(sixth.statusCode, 429);
  assert.match(sixth.json().error.message, /15 minutes/);
});

test("JSON bodies over 1 MB are refused with a plain message; a 5 MB photo upload is not affected", async () => {
  const t = await setup();
  const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "x".repeat(1_100_000), mode: "text" });
  assert.equal(r.statusCode, 413, r.body.slice(0, 200));
  assert.match(r.json().error.message, /too large/);
  const photo = Buffer.alloc(5 * 1024 * 1024, 0x20);
  photo[0] = 0xff, (photo[1] = 0xd8), (photo[2] = 0xff);
  const mp = multipart([{ filename: "photo.jpg", type: "image/jpeg", buffer: photo }]);
  assert.equal((await t.request("POST", `/api/patients/${t.patientId}/documents`, mp.payload, mp.headers)).statusCode, 202);
});
