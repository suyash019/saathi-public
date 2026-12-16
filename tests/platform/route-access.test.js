// Item 2: every registered /api route refuses a signed-out visitor (401), and a caregiver from another
// family gets 403/404 on this family's child. Test and debug endpoints are off unless enabled.
const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { createCaregiver } = await import("../../server/security/auth.js");
const { createPatient } = await import("../../server/routes/core.js");

const PUBLIC = new Set(["/api/auth/login", "/api/health", "/api/auth/google/start", "/api/auth/google/callback", "/api/auth/google/mock", "/api/auth/google/config", "/api/invites/:token", "/api/media/saathi-demo.mp4"]);
const CHILD_PARAMS = ["patientId", "pid", "childId"];

function apiRoutes(app) {
  const seen = new Set();
  const out = [];
  for (const r of app.routeList) {
    for (const method of [r.method].flat()) {
      if (method === "HEAD" || method === "OPTIONS" || !r.url.startsWith("/api/")) continue;
      const key = `${method} ${r.url}`;
      if (!seen.has(key)) seen.add(key), out.push({ method, url: r.url });
    }
  }
  return out;
}
const fill = (url, childId) => url.replace(/:(\w+)/g, (_, p) => (CHILD_PARAMS.includes(p) ? childId : "00000000-0000-4000-8000-000000000000"));

test("every /api route answers 401 to a signed-out visitor (except sign-in, health, public invite previews and the demo video)", async () => {
  const t = await setup();
  const routes = apiRoutes(t.app);
  assert.ok(routes.length > 40, `found ${routes.length} routes`);
  const open = [];
  for (const r of routes) {
    if (PUBLIC.has(r.url)) continue;
    const res = await t.app.inject({ method: r.method, url: fill(r.url, t.patientId), payload: r.method === "GET" ? undefined : {}, headers: { "x-requested-with": "caregiver-app" } });
    if (res.statusCode !== 401) open.push(`${r.method} ${r.url} -> ${res.statusCode}`);
  }
  assert.deepEqual(open, [], `routes that didn't refuse a signed-out visitor:\n${open.join("\n")}`);
});

test("a caregiver from another family gets 403/404 on every route about this family's child", async () => {
  const t = await setup();
  // Another family: their own caregiver and child, signed in.
  const email = `stranger-${Math.random().toString(36).slice(2)}@example.com`;
  const strangerId = createCaregiver(t.db, { email, name: "Stranger", password: "stranger-password-1" });
  createPatient(t.db, strangerId, { display_name: "Their Child" });
  const login = await t.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "stranger-password-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const leaks = [];
  for (const r of apiRoutes(t.app)) {
    if (PUBLIC.has(r.url) || !CHILD_PARAMS.some((p) => r.url.includes(`:${p}`))) continue;
    const res = await t.app.inject({ method: r.method, url: fill(r.url, t.patientId), payload: r.method === "GET" ? undefined : {}, headers: { cookie, "x-requested-with": "caregiver-app" } });
    if (![403, 404].includes(res.statusCode)) leaks.push(`${r.method} ${r.url} -> ${res.statusCode}`);
  }
  assert.deepEqual(leaks, [], `routes that didn't refuse another family:\n${leaks.join("\n")}`);
});

test("test and debug endpoints are off unless SAATHI_DEBUG_ENDPOINTS=1, and parent-only when on", async () => {
  const t = await setup();
  const url = `/api/children/${t.patientId}/notification-prefs/test`;
  delete process.env.SAATHI_DEBUG_ENDPOINTS;
  const off = await t.request("POST", url, {});
  assert.equal(off.statusCode, 404, `${url} off: ${off.body}`);
  process.env.SAATHI_DEBUG_ENDPOINTS = "1";
  try {
    // The text-message test endpoint is gone, even with debug endpoints on.
    assert.equal((await t.request("POST", "/api/notifications/test-sms", {})).statusCode, 404);
    // Creating a child makes its creator a parent; make the setup caregiver a non-parent for this check.
    t.db.prepare("UPDATE caregiver_patients SET role = 'family_caregiver' WHERE caregiver_id = ?").run(t.caregiverId);
    const notParent = await t.request("POST", `/api/children/${t.patientId}/notification-prefs/test`, {});
    assert.equal(notParent.statusCode, 403, notParent.body);
    t.db.prepare("UPDATE caregiver_patients SET role = 'parent' WHERE caregiver_id = ?").run(t.caregiverId);
    const parent = await t.request("POST", `/api/children/${t.patientId}/notification-prefs/test`, {});
    assert.notEqual(parent.statusCode, 403, parent.body);
    assert.notEqual(parent.statusCode, 404, parent.body);
  } finally {
    delete process.env.SAATHI_DEBUG_ENDPOINTS;
  }
});
