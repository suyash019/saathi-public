// Shared test setup: in-memory database, app instance, signed-in caregiver with one patient.
process.env.NODE_ENV = "test";
process.env.LLM_PROVIDER ??= "mock";
process.env.EMBEDDINGS_PROVIDER ??= "local";
process.env.JOBS_ENABLED = "false";
process.env.CAREGIVER_SKIP_DOTENV = "1";

const { openDatabase } = await import("../server/db/connection.js");
const { buildApp } = await import("../server/app.js");
const { createCaregiver } = await import("../server/security/auth.js");
const { createPatient } = await import("../server/routes/core.js");
const { makeContext, executeTool } = await import("../server/tools/registry.js");

export async function setup({ patients = 1 } = {}) {
  const db = openDatabase(":memory:");
  const app = await buildApp({ db, logger: false });
  const email = `cg-${Math.random().toString(36).slice(2)}@example.com`;
  const caregiverId = createCaregiver(db, { email, name: "Test Caregiver", password: "test-password-1" });
  const patientIds = [];
  for (let i = 0; i < patients; i++) patientIds.push(createPatient(db, caregiverId, { display_name: `Patient ${i + 1}` }));
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { "x-requested-with": "caregiver-app" },
    payload: { email, password: "test-password-1" },
  });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const request = (method, url, payload, headers = {}) =>
    app.inject({ method, url, payload, headers: { cookie, "x-requested-with": "caregiver-app", ...headers } });
  const ctx = (patientId = patientIds[0], actor = "caregiver") => makeContext({ db, caregiverId, patientId, actor, timezone: "America/New_York" });
  const tool = (name, input, opts = {}) => executeTool(name, input, ctx(opts.patientId, opts.actor));
  return { db, app, caregiverId, patientId: patientIds[0], patientIds, request, ctx, tool, cookie, email };
}

/** A second, unrelated caregiver with their own patient (for isolation tests). */
export function otherCaregiver(db) {
  const caregiverId = createCaregiver(db, { email: `other-${Math.random().toString(36).slice(2)}@example.com`, name: "Other", password: "other-password-1" });
  const patientId = createPatient(db, caregiverId, { display_name: "Someone Else" });
  return { caregiverId, patientId };
}
