// Fix 7: the proxy is trusted only when TRUST_PROXY=1 (exactly one hop, for a deployment behind a known
// proxy). In either setting a faked X-Forwarded-For can't get around the sign-in or Ask Saathi limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { createCaregiver } from "../../server/security/auth.js";

function withEnv(vars, fn) {
  return async () => {
    const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    try {
      await fn();
    } finally {
      for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  };
}

async function signInFloods(t, fakeXff, email = `victim-${Math.random().toString(36).slice(2)}@example.com`) {
  createCaregiver(t.db, { email, name: "Victim", password: "right-password-1" });
  const codes = [];
  for (let i = 0; i < 11; i++) {
    const r = await t.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app", "x-forwarded-for": fakeXff(i) }, payload: { email, password: `wrong-${i}` } });
    codes.push(r.statusCode);
  }
  return codes;
}

async function assistantFloods(t, fakeXff) {
  const codes = [];
  for (let i = 0; i < 4; i++) {
    const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "what's next?", mode: "text", page: { path: "/" } }, { "x-forwarded-for": fakeXff(i) });
    codes.push(r.statusCode);
  }
  return codes;
}

test(
  "fix 7: by default the proxy is not trusted; X-Forwarded-For is ignored for both limits",
  withEnv({ TRUST_PROXY: undefined, TRUST_PROXY_HOPS: undefined, SAATHI_RATE_PER_IP: "3" }, async () => {
    const t = await setup();
    // Each attempt claims a new address; the limits still see one client.
    const login = await signInFloods(t, (i) => `198.51.100.${i}`);
    assert.deepEqual(login.slice(0, 6), [...Array(5).fill(401), 429], "five wrong passwords, then the 6th is refused (SAATHI_LOGIN_FAILURES)");
    const ask = await assistantFloods(t, (i) => `198.51.100.${i}`);
    assert.deepEqual(ask, [200, 200, 200, 429]);
  }),
);

test(
  "fix 7: with TRUST_PROXY=1, only the address the proxy appended counts; a faked first hop changes nothing",
  withEnv({ TRUST_PROXY: "1", TRUST_PROXY_HOPS: undefined, SAATHI_RATE_PER_IP: "3" }, async () => {
    const t = await setup();
    const email = `victim-${Math.random().toString(36).slice(2)}@example.com`;
    const login = await signInFloods(t, (i) => `10.9.8.${i}, 203.0.113.7`, email);
    assert.deepEqual(login.slice(0, 6), [...Array(5).fill(401), 429], "five wrong passwords, then the 6th is refused (SAATHI_LOGIN_FAILURES)");
    // A different real client (the hop the proxy appended) is tracked on its own.
    const fresh = await t.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app", "x-forwarded-for": "203.0.113.9" }, payload: { email, password: "wrong" } });
    assert.equal(fresh.statusCode, 401, "another client behind the proxy isn't locked out");
    const ask = await assistantFloods(t, (i) => `10.9.8.${i}, 203.0.113.7`);
    assert.deepEqual(ask, [200, 200, 200, 429]);
    // A different real client behind the same proxy has its own allowance.
    const other = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "what's next?", mode: "text", page: { path: "/" } }, { "x-forwarded-for": "203.0.113.8" });
    assert.equal(other.statusCode, 200);
  }),
);

test("fix 7: render.yaml turns proxy trust on for the hosted demo", async () => {
  const { readFileSync } = await import("node:fs");
  const yaml = readFileSync(new URL("../../render.yaml", import.meta.url), "utf8");
  assert.match(yaml, /^\s+- key: TRUST_PROXY\r?\n\s+value: "1"\s*$/m);
});

test(
  "finding 7: with TRUST_PROXY=2, rotating a spoofed hop can't get unlimited guesses at one account",
  withEnv({ TRUST_PROXY: "2", TRUST_PROXY_HOPS: undefined, SAATHI_LOGIN_FAILURES_PER_ACCOUNT: undefined }, async () => {
    const t = await setup();
    const email = `victim-${Math.random().toString(36).slice(2)}@example.com`;
    createCaregiver(t.db, { email, name: "Victim", password: "right-password-1" });
    const codes = [];
    for (let i = 0; i < 22; i++) {
      const r = await t.app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "x-requested-with": "caregiver-app", "x-forwarded-for": `203.0.113.${i}, 9.9.9.9` },
        payload: { email, password: `wrong-${i}` },
      });
      codes.push(r.statusCode);
    }
    assert.deepEqual(codes.slice(0, 20), Array(20).fill(401), "each spoofed address looks new");
    assert.deepEqual(codes.slice(20), [429, 429], "but the account itself locks after 20 failures");
  }),
);
