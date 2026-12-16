// Server entry point.
import { config, integrationStatus } from "./config.js";
import { getDb } from "./db/connection.js";
import { buildApp } from "./app.js";
import { clockOffsetMs } from "./lib/util.js";

const db = getDb();
const app = await buildApp({ db });
if (process.env.SAATHI_APPLE_DEMO === "1" && process.env.SAATHI_LOCAL_VISIT &&
    config.host === "127.0.0.1" && process.env.SAATHI_PRIVATE_DEMO === "1" && process.env.SAATHI_OFFLINE === "1") {
  const {localModel} = await import("./llm/apple-local.js");
  const apple = localModel();
  const {localSpeech}=await import("./llm/local-speech.js");
  Object.assign(app.services,localSpeech(),{runAgent:apple.runAgent,readPhoto:apple.readPhoto,familyModel:"apple-local"});
  app.addHook("onClose", async () => apple.close());
  process.once("exit",apple.close);
  console.log("Ask Saathi is using Apple Intelligence and Vision on this Mac.");
}

// Operator-listed real accounts join the fictional demo family (DEMO_FAMILY_LINKS; see server/family/demo-links.js).
if (process.env.DEMO_FAMILY_LINKS) (await import("./family/demo-links.js")).applyDemoFamilyLinks(db);
(await import("./family/shared-demo.js")).warnOnDefaultDemoPassword();

// Background jobs (proactive notifications, briefings) start if the module exists.
try {
  const jobs = await import("./jobs/runner.js");
  // Jobs follow the same clock as the app: with SAATHI_DEMO_NOW set, reminders and nudges fire on the
  // sample day; without it the offset is 0 and this is real time.
  if (config.jobs.enabled) jobs.startJobs?.({ db, app, clock: () => new Date(Date.now() + clockOffsetMs()) });
} catch (e) {
  if (e.code !== "ERR_MODULE_NOT_FOUND") throw e;
}

const address = await app.listen({ port: config.port, host: config.host });
const status = integrationStatus();
if (app.services.familyModel) status.llm = { mode:app.services.familyModel,live:true,detail:"family chat only" };
if (app.services.speechStatus) status.speech = { mode:"local",live:true,detail:app.services.speechStatus.note };
console.log(`\nCaregiver platform on ${address}  (synthetic data only)`);
for (const [k, v] of Object.entries(status)) console.log(`  ${k.padEnd(15)} ${v.live ? "live " : "mock "} ${v.mode}${v.detail ? ` - ${v.detail}` : ""}`);
