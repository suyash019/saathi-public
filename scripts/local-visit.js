// One local visit = one process, clock and private fixture directory.
// Never inherit a user's database paths, external integrations or provider settings.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

if (!existsSync("web/dist/index.html")) throw new Error("Build the web app first (npm run build).");
// A different start time lets browser tests exercise the real reminder jobs.
const start = process.argv.slice(2).find(a => !a.startsWith("--")) ?? "16:05";
if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start)) throw new Error("Expected a local start time in HH:MM format");
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot,
  CAREGIVER_SKIP_DOTENV: "1", LLM_PROVIDER: "mock", EMBEDDINGS_PROVIDER: "local",
  SAATHI_OFFLINE: "1", SAATHI_PRIVATE_DEMO: "1", SAATHI_DEMO_NOW: `2026-12-03T${start}`,
  HOST: "127.0.0.1", PORT: "0", SAATHI_LOCAL_VISIT: randomUUID(),
  DATA_DIR: mkdtempSync(join(tmpdir(), "saathi-visit-")),
};
if (process.argv.includes("--apple")) env.SAATHI_APPLE_DEMO = "1";
if (process.argv.includes("--linked")) {
  env.SAATHI_LINKED_VISIT = "1";
  execFileSync(process.execPath, ["scripts/seed-demo.js", "--fixture"], { env, stdio: ["ignore", "ignore", "inherit"] });
  console.log("Local rehearsal. Open this loopback address in separate browsers to share the seeded family.");
} else {
  console.log("New fictional Thursday. Switch Mom and Grandma in this browser. A separate browser starts its own family.");
}
const child = spawn(process.execPath, ["server/index.js"], { env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", code => { process.exitCode = code ?? 0; });
