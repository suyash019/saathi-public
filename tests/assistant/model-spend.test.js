// Red-team finding 3: model calls outside Ask Saathi count toward the daily spend cap, and model-backed
// app tools have a per-person daily allowance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { recordUsage, spentToday, resetBudgetForTests, takeToolModelCall, MODEL_TOOLS } from "../../server/llm/budget.js";

test("extraction usage is recorded into the daily spend", async () => {
  resetBudgetForTests();
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../server/llm/provider.js", import.meta.url), "utf8");
  const extract = src.slice(src.indexOf("export async function extractStructured"), src.indexOf("export async function generateText"));
  assert.equal((extract.match(/recordUsage\(/g) ?? []).length, 2, "both the api and claude-code branches record usage");
  recordUsage({ input_tokens: 1_000_000, output_tokens: 0 }, { agent: "extract" });
  assert.ok(spentToday() > 0);
  resetBudgetForTests();
});

test("model-backed app tools have a per-person daily allowance", () => {
  resetBudgetForTests();
  process.env.SAATHI_MODEL_TOOL_CALLS_PER_PERSON_PER_DAY = "2";
  try {
    const now = new Date("2031-01-01T10:00:00Z");
    assert.ok(MODEL_TOOLS.has("check_meal_compatibility"));
    assert.equal(takeToolModelCall("a", now), true);
    assert.equal(takeToolModelCall("a", now), true);
    assert.equal(takeToolModelCall("a", now), false);
    assert.equal(takeToolModelCall("b", now), true, "per person");
    assert.equal(takeToolModelCall("a", new Date("2031-01-02T00:01:00Z")), true, "a new UTC day");
  } finally {
    delete process.env.SAATHI_MODEL_TOOL_CALLS_PER_PERSON_PER_DAY;
    resetBudgetForTests();
  }
});
