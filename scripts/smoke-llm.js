// Smoke test for the configured LLM provider: one structured extraction and one tool call.
// Usage: node scripts/smoke-llm.js   (uses LLM_PROVIDER / ANTHROPIC_API_KEY / Claude Code sign-in)
import { z } from "zod";
import { config } from "../server/config.js";
import { openDatabase } from "../server/db/connection.js";
import { createCaregiver } from "../server/security/auth.js";
import { createPatient } from "../server/routes/core.js";
import { loadTools, getTool, makeContext } from "../server/tools/registry.js";
import { extractStructured, runAgentLoop } from "../server/llm/provider.js";

console.log(`provider: ${config.llm.provider} (${config.llm.providerReason})`);
const t0 = Date.now();
const out = await extractStructured({
  system: "Extract the medication from the text. Use null for anything not stated.",
  content: "Discharge med: Lisinopril 20 mg tablet, take 1 tablet by mouth once daily in the morning.",
  schema: z.object({ name: z.string(), strength: z.string().nullable(), frequency: z.string().nullable(), prescriber: z.string().nullable() }),
});
console.log("structured:", out.data, `${Date.now() - t0} ms`, "| tokens:", out.usage);

await loadTools();
const db = openDatabase(":memory:");
const cg = createCaregiver(db, { email: "smoke@example.com", name: "Smoke", password: "x-smoke-test" });
const pid = createPatient(db, cg, { display_name: "Smoke Patient" });
const now = new Date().toISOString();
db.prepare("INSERT INTO allergies(id, patient_id, substance, category, reaction, created_at, updated_at) VALUES ('a', ?, 'peanuts', 'food', 'hives', ?, ?)").run(pid, now, now);
const t1 = Date.now();
const r = await runAgentLoop({
  agent: { name: "assistant", system: "You answer using tools only. Be brief." },
  tools: [getTool("get_patient_allergies")],
  ctx: makeContext({ db, caregiverId: cg, patientId: pid, actor: "agent:assistant" }),
  user: "What is the patient allergic to?",
  maxTurns: 4,
});
console.log("agent:", r.text, "| tool calls:", r.toolCalls.map((c) => `${c.name}:${c.ok}`), `${Date.now() - t1} ms`, "| tokens:", r.usage);
