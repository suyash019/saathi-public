// Red-team finding 12: invite tokens never reach the request logs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redactUrl, redactText, loggerOptions } from "../../server/lib/log-redact.js";

test("invite tokens are masked in logged paths and text", () => {
  const token = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  assert.equal(redactUrl(`/api/invites/${token}/accept?x=1`), "/api/invites/[redacted]/accept");
  assert.equal(redactUrl(`/api/invites/${token}`), "/api/invites/[redacted]");
  assert.equal(redactUrl("/api/patients/p1/documents"), "/api/patients/p1/documents");
  assert.ok(!redactText(`see https://app.example/invite/${token}`).includes(token));
  const ser = loggerOptions().serializers.req({ method: "GET", url: `/api/invites/${token}`, ip: "127.0.0.1" });
  assert.ok(!JSON.stringify(ser).includes(token));
});
