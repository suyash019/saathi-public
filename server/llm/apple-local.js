// Opt-in local demo and evaluations only. Calendar extraction uses the same checked draft tool as the API.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { makeContext, executeTool } from "../tools/registry.js";
import { FAMILY_INSTRUCTIONS } from "./agents.js";
import { GUIDE_INSTRUCTIONS } from "../assistant/product-guide.js";
import { LlmUnavailableError } from "./provider.js";

export function localModel({ measure = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "saathi-apple-"));
  const binary = join(dir, "assistant");
  const close = () => rmSync(dir, { recursive: true, force: true });
  try {
    execFileSync("swiftc", ["-parse-as-library", fileURLToPath(new URL("./on-device.swift", import.meta.url)), "-o", binary]);
    execFileSync(binary, ["--check"], { timeout: 10000 });
  } catch (e) {
    close();
    throw e;
  }
  const calls = [];
  const invoke = (args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile(binary, args, { timeout: 20000, maxBuffer: 32000 }, (err, out) => {
        if (err) reject(new LlmUnavailableError("On-device processing unavailable or timed out"));
        else resolve(out.trim());
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  const readPhoto = (data) => invoke(["--read-photo"], data);
  const runAgent = async (name, { user, history = [], db, caregiverId, patientId, timezone, services }) => {
    if (name === "family_guide") {
      const text = await invoke([], JSON.stringify({ instructions: GUIDE_INSTRUCTIONS, prompt: user }));
      if (measure) calls.push({ choice: text.slice(0, 180) });
      return { text, toolCalls: [], provider: "apple-local", model: "SystemLanguageModel" };
    }
    if (name === "family_schedule") {
      const instructions =
        'Extract a single calendar request as JSON only. Use {"action":"add","title":"reading"} for a new activity, including finding time for it. Use {"action":"edit","title":"park"} only when moving or resizing an existing activity. Copy the full activity name verbatim without articles, times, duration or surrounding events. No other fields. For a short follow-up keep the pending title and action.';
      const prev = services?.turn?.scheduleRequest?.previous;
      const prompt = prev ? JSON.stringify({ pending: { title: prev.title, action: prev.action }, request: user }) : user;
      const text = await invoke([], JSON.stringify({ instructions, prompt }));
      if (measure) calls.push({ choice: text.slice(0, 180) });
      const reply = { text, toolCalls: [], provider: "apple-local", model: "SystemLanguageModel" };
      let input;
      try {
        input = JSON.parse(text.replace(/^\s*\x60{3}(?:json)?|\x60{3}\s*$/gi, ""));
      } catch {
        return reply;
      }
      const ctx = makeContext({
        db,
        caregiverId,
        patientId,
        timezone,
        actor: "agent:family_schedule",
        services: { ...services, allowTools: new Set(["draft_today_event"]) },
      });
      // The local model supplies only the intent and subject. Time comes from the user.
      if (!input || typeof input !== "object") return reply;
      input = { action: input.action, title: input.title };
      const result = await executeTool("draft_today_event", input, ctx);
      reply.toolCalls.push({ name: "draft_today_event", input, ok: result.ok });
      return reply;
    }
    if (name !== "family") throw new LlmUnavailableError("On-device replies are available for family chat only");
    const prompt =
      history
        .slice(-4)
        .map((m) => m.role + ": " + m.content.slice(0, 320))
        .join("\n") +
      "\n" +
      user;
    const trace = { choice: null };
    if (measure) calls.push(trace);
    const text = await invoke([], JSON.stringify({ instructions: FAMILY_INSTRUCTIONS, prompt }));
    if (measure) trace.choice = text.slice(0, 180);
    return { text, toolCalls: [], provider: "apple-local", model: "SystemLanguageModel" };
  };
  return { runAgent, readPhoto, calls, close };
}
