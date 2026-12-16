// Fix 9: the hosted demo keeps the advertised model caps (20 a person, 70 in total per day) and keeps
// the nudge jobs on. The image, the blueprint and the code defaults must agree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const envOf = (dockerfile) => Object.fromEntries([...dockerfile.matchAll(/^\s*(?:ENV\s+)?([A-Z_]+)=(\S+?)\s*\\?\s*$/gm)].map((m) => [m[1], m[2]]));

test("fix 9: the Docker image keeps the advertised caps and the nudge jobs", () => {
  const env = envOf(read("Dockerfile"));
  assert.equal(env.SAATHI_MODEL_TURNS_PER_PERSON_PER_DAY, "20");
  assert.equal(env.SAATHI_MODEL_TURNS_PER_DAY, "70");
  assert.equal(env.JOBS_ENABLED, "true", "nudge jobs stay on (config.js turns them on only for exactly 'true')");
});

test("fix 9: the code defaults and the blueprint agree with the image", () => {
  const orch = read("server/assistant/orchestrator.js");
  assert.match(orch, /SAATHI_MODEL_TURNS_PER_PERSON_PER_DAY \?\? 20\)/);
  assert.match(orch, /SAATHI_MODEL_TURNS_PER_DAY \?\? 70\)/);
  const yaml = read("render.yaml");
  assert.doesNotMatch(yaml, /SAATHI_MODEL_TURNS_PER|JOBS_ENABLED/, "the blueprint doesn't override them");
});

test("fix 9: background jobs never reach a model unless JOBS_USE_MODEL=1", async () => {
  const { runTick } = await import("../../server/jobs/runner.js");
  const { config } = await import("../../server/config.js");
  const provider = await import("../../server/llm/provider.js");
  const { openDatabase } = await import("../../server/db/connection.js");
  const db = openDatabase(":memory:");
  const was = config.llm.provider;
  config.llm.provider = "api"; // a model is configured, as on a host with a key
  const seen = [];
  const refused = [];
  const registry = {
    probe: {
      everyMinutes: 0,
      run: async () => {
        seen.push(provider.llmAvailable());
        if (!provider.llmAvailable()) refused.push(await provider.generateText({ system: "x", user: "y" }).then(() => "called", (e) => e.constructor.name));
      },
    },
  };
  try {
    await runTick({ db, registry, force: true });
    assert.deepEqual(seen, [false], "inside a job the model is unavailable");
    assert.deepEqual(refused, ["LlmUnavailableError"], "and a real model call is refused before any request");
    process.env.JOBS_USE_MODEL = "1";
    await runTick({ db, registry, force: true });
    assert.deepEqual(seen, [false, true], "only when explicitly allowed");
  } finally {
    delete process.env.JOBS_USE_MODEL;
    config.llm.provider = was;
  }
});
