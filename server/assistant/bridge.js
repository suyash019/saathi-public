// Calls into tools owned by other workstreams, discovered at runtime. Other modules may not be
// finished, so every call checks the tool exists, picks an agent identity that is allowed to
// call it, and adapts the input to the tool's declared JSON schema. Failures are reported, never
// hidden: the caller says "unavailable, please check" instead of guessing.
import { getTool, executeTool, makeContext, toolJsonSchema } from "../tools/registry.js";

/** Specialists the central assistant may act through (the same set consult_agent can reach). */
export const SPECIALISTS = ["scheduling", "medication", "therapy", "nutrition", "documents", "logs"];

/** First registered tool among candidate names. */
export function findTool(candidates) {
  for (const n of candidates) {
    const t = getTool(n);
    if (t) return t;
  }
  return null;
}

/** Agent identity that may call `def`: the given preferred agents first, then any specialist. Never caregiver-only tools. */
export function actorFor(def, preferred = ["assistant"]) {
  const allowed = (a) => def.agents === "*" || (Array.isArray(def.agents) && def.agents.includes(a));
  for (const a of [...preferred, ...SPECIALISTS]) if (allowed(a)) return `agent:${a}`;
  return null;
}

/**
 * Execute a tool as an agent. Returns the executeTool result plus `tool` and `actor`, or
 * { ok:false, error:{code:'unavailable'} } when the tool is missing or not callable by agents.
 */
export async function callAs({ db, caregiverId, patientId, timezone, services }, name, input, { preferred, onEvent } = {}) {
  const def = getTool(name);
  if (!def) return { ok: false, tool: name, error: { code: "unavailable", message: `${name} is not available yet` } };
  const actor = actorFor(def, preferred);
  if (!actor) return { ok: false, tool: name, error: { code: "tool_not_permitted", message: `${name} is caregiver-only` } };
  onEvent?.({ type: "tool_call", name, input });
  const ctx = makeContext({ db, caregiverId, patientId, actor, timezone, services });
  const r = await executeTool(name, input, ctx);
  onEvent?.({ type: "tool_result", name, ok: r.ok });
  return { ...r, tool: name, actor };
}

/** Top-level JSON schema properties of a tool (empty object when unknown). */
export function schemaOf(def) {
  try {
    return toolJsonSchema(def);
  } catch {
    return { type: "object", properties: {} };
  }
}

/**
 * Build an input object for a tool from aliases: wanted = [[['query','q','text'], value], ...].
 * Returns null when a required property cannot be filled.
 */
export function adaptInput(def, wanted) {
  const schema = schemaOf(def);
  const props = schema.properties ?? {};
  const input = {};
  for (const [aliases, value] of wanted) {
    if (value === undefined || value === null) continue;
    const key = aliases.find((a) => a in props);
    if (!key) continue;
    const p = props[key];
    input[key] = p?.type === "array" && !Array.isArray(value) ? [value] : value;
  }
  for (const req of schema.required ?? []) if (!(req in input)) return null;
  return input;
}

const variantsOf = (s) => (s?.anyOf ?? s?.oneOf ?? (s ? [s] : [])).flatMap((v) => (v.anyOf || v.oneOf ? variantsOf(v) : [v]));
const constOf = (p) => (p?.const !== undefined ? [p.const] : Array.isArray(p?.enum) ? p.enum : []);

/**
 * Build input for a schedule-proposal tool from a list of semantic operations:
 *   { kind:'move', task_id, start_at, date?, time? } | { kind:'add', title, category, start_at, duration_minutes, notes? }
 * Adapts to the tool's schema: an array of operations (optionally a discriminated union) or a single flat change.
 */
export function buildProposalInput(def, { reason, operations }) {
  const schema = schemaOf(def);
  const props = schema.properties ?? {};
  const reasonKey = ["reason", "rationale", "explanation", "summary", "note", "notes", "description"].find((k) => k in props);
  const arrayKey = Object.keys(props).find((k) => props[k]?.type === "array" && /op|change|edit|action|item/i.test(k));
  const build = (opSchemaVariants, op) => {
    const wantedKinds = op.kind === "move" ? ["move", "move_task", "reschedule", "update", "update_task", "modify"] : ["add", "add_task", "create", "create_task", "insert"];
    for (const v of opSchemaVariants) {
      const vp = v.properties ?? {};
      const discKey = Object.keys(vp).find((k) => constOf(vp[k]).length && /^(op|type|action|kind|operation)$/i.test(k));
      let disc = null;
      if (discKey) {
        disc = constOf(vp[discKey]).find((c) => wantedKinds.includes(String(c)));
        if (!disc) continue;
      }
      const out = {};
      if (discKey) out[discKey] = disc;
      const put = (aliases, value) => {
        if (value === undefined || value === null) return;
        const k = aliases.find((a) => a in vp);
        if (k) out[k] = value;
      };
      if (op.kind === "move") {
        put(["task_id", "taskId", "id", "target_task_id"], op.task_id);
        put(["start_at", "new_start_at", "new_start", "to_start_at", "start", "to"], op.start_at);
        put(["date", "new_date"], op.date);
        put(["time", "new_time", "start_time"], op.time);
      } else {
        put(["title", "name"], op.title);
        put(["category"], op.category);
        put(["start_at", "start", "new_start_at"], op.start_at);
        put(["duration_minutes", "duration"], op.duration_minutes);
        put(["notes", "description", "instructions"], op.notes);
        put(["constraint_type"], op.constraint_type);
        put(["date"], op.date);
        put(["time", "start_time"], op.time);
      }
      put(["reason", "note"], op.reason);
      const missing = (v.required ?? []).filter((r) => !(r in out));
      if (!missing.length) return out;
    }
    return null;
  };
  if (arrayKey) {
    const variants = variantsOf(props[arrayKey].items);
    const ops = operations.map((op) => build(variants, op));
    if (ops.some((o) => !o)) return null;
    const input = { [arrayKey]: ops };
    if (reasonKey) input[reasonKey] = reason;
    for (const req of schema.required ?? []) if (!(req in input)) return null;
    return input;
  }
  // Flat single-change tool.
  if (operations.length !== 1) return null;
  const single = build([schema], operations[0]);
  if (!single) return null;
  if (reasonKey && !(reasonKey in single)) single[reasonKey] = reason;
  return single;
}

export const PROPOSAL_TOOLS = ["propose_schedule_changes", "propose_schedule_change", "create_schedule_proposal"];

/** Find a proposal id in a tool result of unknown shape. */
export function proposalIdFrom(data) {
  if (!data || typeof data !== "object") return null;
  return data.proposal_id ?? data.proposal?.id ?? data.id ?? data.proposalId ?? null;
}

/**
 * Create a schedule proposal (never a direct change) from semantic operations.
 * Prefers the scheduling workstream's proposal tool; if that tool is not registered yet, uses its
 * module function proposeChanges() (server/scheduling/operations.js) when present.
 * @returns {Promise<{ok:true, proposal_id:string|null, via:string, data:any}|{ok:false, error:{code:string,message:string}}>}
 */
export async function createScheduleProposal(env, { reason, operations, preferred = ["assistant", "scheduling"], onEvent }) {
  const def = findTool(PROPOSAL_TOOLS);
  if (def) {
    const input = buildProposalInput(def, { reason, operations });
    if (!input) return { ok: false, error: { code: "unrecognized_input", message: "the scheduling tool's input format was not recognized" } };
    const r = await callAs(env, def.name, input, { preferred, onEvent });
    if (!r.ok) return { ok: false, error: r.error, tool: def.name };
    return { ok: true, proposal_id: proposalIdFrom(r.data), via: `tool:${def.name}`, data: r.data, tool: def.name };
  }
  let mod = null;
  try {
    mod = await import("../scheduling/operations.js");
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND") console.warn(`[assistant] scheduling module failed to load: ${e?.message}`);
  }
  if (typeof mod?.proposeChanges !== "function") return { ok: false, error: { code: "unavailable", message: "scheduling is not available yet" } };
  const ops = operations.map((o) =>
    o.kind === "move"
      ? { op: "move", task_id: o.task_id, start_at: o.start_at, ...(o.reason ? { reason: o.reason } : {}) }
      : { op: "create", title: o.title, category: o.category, start_at: o.start_at, duration_minutes: o.duration_minutes ?? 60, ...(o.notes ? { notes: o.notes } : {}) },
  );
  onEvent?.({ type: "tool_call", name: "scheduling:propose_changes" });
  try {
    const p = mod.proposeChanges(env.db, { patientId: env.patientId, caregiverId: env.caregiverId, actor: `agent:${preferred[0]}`, requestSummary: reason, operations: ops });
    onEvent?.({ type: "tool_result", name: "scheduling:propose_changes", ok: true });
    return { ok: true, proposal_id: p?.id ?? null, via: "module:scheduling", data: p, tool: "scheduling:propose_changes" };
  } catch (e) {
    onEvent?.({ type: "tool_result", name: "scheduling:propose_changes", ok: false });
    return { ok: false, error: { code: e?.code ?? "proposal_failed", message: e?.message ?? "the proposal could not be created" }, tool: "scheduling:propose_changes" };
  }
}
