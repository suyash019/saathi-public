// Item 7: logs never carry message or note text, file contents, passwords, cookies, tokens or keys;
// production errors carry no stack or SQL; cookies and headers are locked down; CORS only for the
// configured frontend origin.
const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { Writable } = await import("node:stream");
const { openDatabase } = await import("../../server/db/connection.js");
const { buildApp } = await import("../../server/app.js");
const { createCaregiver, } = await import("../../server/security/auth.js");
const { createPatient } = await import("../../server/routes/core.js");
const { multipart, useTempDocumentsDir } = await import("../documents/doc-helpers.js");
const { redactForLog } = await import("../../server/lib/log-redact.js");

useTempDocumentsDir();

async function appWithLog(extraRoutes) {
  const lines = [];
  const stream = new Writable({ write(chunk, _e, cb) { lines.push(String(chunk)); cb(); } });
  const db = openDatabase(":memory:");
  const app = await buildApp({ db, logger: { stream } });
  extraRoutes?.(app);
  const email = `log-${Math.random().toString(36).slice(2)}@example.com`;
  const caregiverId = createCaregiver(db, { email, name: "Log Test", password: "PLANTED-PASSWORD-1" });
  const patientId = createPatient(db, caregiverId, { display_name: "Log Child" });
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "PLANTED-PASSWORD-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const req = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers: { cookie, "x-requested-with": "caregiver-app", ...headers } });
  return { app, lines, req, cookie, patientId, login };
}

test("a planted secret in a message, a search, a file, a password, a cookie and a key never reaches the logs", async () => {
  const captured = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => captured.push(a.map(String).join(" "));
  try {
    const t = await appWithLog();
    await t.req("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "PLANTED-MESSAGE-TEXT what's next", mode: "text" });
    await t.req("GET", `/api/patients/${t.patientId}/documents?q=PLANTED-QUERY-TEXT`);
    const mp = multipart([{ filename: "note.txt", type: "text/plain", buffer: Buffer.from("PLANTED-FILE-CONTENT about the day") }]);
    await t.req("POST", `/api/patients/${t.patientId}/documents`, mp.payload, mp.headers);
    await t.req("GET", "/api/patients", undefined, { authorization: "Bearer sk-ant-PLANTEDKEY1234567890abcdef" });
    console.error("[test] upstream said", "key sk-ant-PLANTEDKEY1234567890abcdef cookie cg_session=PLANTEDCOOKIE");
    const all = [...t.lines, ...captured].join("\n");
    const token = t.cookie.split("=")[1];
    for (const secret of ["PLANTED-MESSAGE-TEXT", "PLANTED-QUERY-TEXT", "PLANTED-FILE-CONTENT", "PLANTED-PASSWORD-1", "sk-ant-PLANTEDKEY", "PLANTEDCOOKIE", token]) assert.ok(!all.includes(secret), `the log contains ${secret}`);
    assert.ok(t.lines.length > 0, "requests were logged");
  } finally {
    Object.assign(console, orig);
  }
});

test("the redaction helper removes keys, bearer tokens, cookies and passwords", () => {
  const out = redactForLog({ headers: { cookie: "cg_session=abc", authorization: "Bearer xyz" }, note: "key sk-ant-abcdefghijklmnop1234", password: "hunter2" });
  const s = JSON.stringify(out);
  for (const bad of ["abc", "xyz", "sk-ant-abcdefghijklmnop1234", "hunter2"]) assert.ok(!s.includes(bad), s);
});

test("a server error answers with a plain message: no stack trace, no SQL", async () => {
  const t = await appWithLog((app) => app.get("/api/test-boom", async () => { throw new Error("SQLITE_ERROR: near \"DROP\": syntax error in SELECT * FROM secret_table"); }));
  const r = await t.req("GET", "/api/test-boom");
  assert.equal(r.statusCode, 500);
  assert.doesNotMatch(r.body, /SQLITE|SELECT|secret_table|at .*\.js:\d+|stack/i, r.body);
  assert.match(r.json().error.message, /Something went wrong/);
});

test("session cookie is httpOnly and SameSite=Lax, and Secure when forced or on https", async () => {
  const t = await appWithLog();
  const c = t.login.headers["set-cookie"];
  assert.match(c, /HttpOnly/i);
  assert.match(c, /SameSite=Lax/i);
  process.env.SAATHI_COOKIE_SECURE = "1";
  try {
    const s = await appWithLog();
    assert.match(s.login.headers["set-cookie"], /Secure/i);
  } finally {
    delete process.env.SAATHI_COOKIE_SECURE;
  }
});

test("every response carries nosniff, X-Frame-Options DENY and Referrer-Policy no-referrer; CORS only for the configured origin", async () => {
  process.env.SAATHI_FRONTEND_ORIGIN = "https://saathi.example";
  try {
    const t = await appWithLog();
    const r = await t.req("GET", "/api/patients", undefined, { origin: "https://evil.example" });
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["referrer-policy"], "no-referrer");
    assert.equal(r.headers["access-control-allow-origin"], undefined, "no CORS for another origin");
    const ok = await t.req("GET", "/api/patients", undefined, { origin: "https://saathi.example" });
    assert.equal(ok.headers["access-control-allow-origin"], "https://saathi.example");
    assert.equal(ok.headers["access-control-allow-credentials"], "true");
    const health = await t.app.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.headers["x-frame-options"], "DENY");
  } finally {
    delete process.env.SAATHI_FRONTEND_ORIGIN;
  }
});
