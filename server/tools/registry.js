// Tool registry: the only way agents (and most UI actions) read or change state.
//
// A tool is defined once with a zod input schema and a handler. executeTool() is the
// single enforcement point: it validates input server-side, checks the caller may use
// the tool, binds the call to the caregiver's active patient (tools never accept a
// patient id from the model), runs the handler, and writes an audit record for writes.
//
// Modules in server/tools/*.js call defineTool() at import time; loadTools() imports them.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { AppError, newId, nowIso, localNow, toJson } from "../lib/util.js";
import { assertPatientAccess } from "../security/auth.js";
import { can, toolPermission, permissionDeniedMessage } from "../family/permissions.js";
import { emitToolChange } from "../notifications/family-changes.js";

const TOOLS = new Map();
const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {object} ToolDef
 * @property {string} name            snake_case, unique
 * @property {string} description     written for the model: when to use it, what it returns
 * @property {import('zod').ZodObject} input  zod object schema (never includes patient_id)
 * @property {'patient'|'caregiver'} [access='patient']  patient = bound to ctx.patientId
 * @property {boolean} [mutates=false]
 * @property {string[]|'*'} [agents=[]] agent names allowed to call it ('*' = all agents)
 * @property {boolean} [ui=false]     callable by the signed-in caregiver via POST /api/patients/:id/tools/:name
 * @property {string} [permission]    family permission the caller needs (server/family/permissions.js);
 *                                    defaults to the central TOOL_PERMISSIONS mapping, else none
 * @property {(input:any, ctx:ToolContext)=>Promise<any>|any} handler
 */

/**
 * @typedef {object} ToolContext
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {string} caregiverId
 * @property {string|null} patientId
 * @property {object|null} patient        patient row (set by executeTool after the access check)
 * @property {string} actor               'caregiver' | 'agent:<name>' | 'system' | 'job:<name>'
 * @property {string} timezone
 * @property {() => {date:string,time:string,local:string,weekday:string}} now  local time in the patient's tz
 * @property {(action:string, details?:object, target?:{table?:string,id?:string}) => void} audit
 * @property {object} [services]          optional injected services (llm, vector store, integrations)
 */

export function defineTool(def) {
  if (!/^[a-z][a-z0-9_]{2,63}$/.test(def.name)) throw new Error(`Invalid tool name ${def.name}`);
  if (TOOLS.has(def.name)) throw new Error(`Duplicate tool ${def.name}`);
  if (!def.input || typeof def.input.safeParse !== "function") throw new Error(`Tool ${def.name} needs a zod input schema`);
  if (def.input.shape && Object.keys(def.input.shape).some((k) => /^patient_?id$/i.test(k)))
    throw new Error(`Tool ${def.name} must not accept a patient id; it is bound from context`);
  TOOLS.set(def.name, { access: "patient", mutates: false, agents: [], ui: false, ...def });
  return def;
}

let loaded = null;
/** Import every tool module once. */
export function loadTools() {
  if (!loaded) {
    const files = readdirSync(HERE).filter((f) => f.endsWith(".js") && f !== "registry.js" && !f.startsWith("_"));
    loaded = Promise.all(files.map((f) => import(pathToFileURL(path.join(HERE, f)).href))).then(() => TOOLS);
  }
  return loaded;
}

export const getTool = (name) => TOOLS.get(name);
export const allTools = () => [...TOOLS.values()];

export function toolsForAgent(agentName) {
  return allTools().filter((t) => t.agents === "*" || (Array.isArray(t.agents) && t.agents.includes(agentName)));
}

/** JSON Schema for the Messages API `input_schema`. */
export function toolJsonSchema(def) {
  const schema = z.toJSONSchema(def.input, { io: "input", unrepresentable: "any" });
  delete schema.$schema;
  if (schema.type !== "object") throw new Error(`Tool ${def.name} input must be an object`);
  return schema;
}

/** Anthropic.Tool[] for an agent. */
export function anthropicToolsFor(agentName) {
  return toolsForAgent(agentName).map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: toolJsonSchema(t),
  }));
}

export function makeContext({ db, caregiverId, patientId = null, actor = "caregiver", timezone, services = {} }) {
  const ctx = {
    db,
    caregiverId,
    patientId,
    patient: null,
    actor,
    timezone: timezone || "America/New_York",
    services,
    now: () => localNow(ctx.timezone),
    /** Write an audit row; returns its id. */
    audit(action, details = {}, target = {}) {
      const id = newId();
      db.prepare(
        "INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(id, caregiverId ?? null, ctx.patientId ?? null, actor, action, target.table ?? null, target.id ?? null, toJson(details), nowIso());
      return id;
    },
  };
  return ctx;
}

/**
 * Execute a tool with full server-side enforcement.
 * Returns { ok: true, data } or { ok: false, error: { code, message, details } }. Never throws for tool errors.
 */
export async function executeTool(name, rawInput, ctx) {
  const def = TOOLS.get(name);
  if (!def) return fail("unknown_tool", `No tool named ${name}`);

  if (ctx.actor.startsWith("agent:")) {
    // A run may be narrowed to an allowlist (the family assistant): anything else is refused here,
    // even if the model names a tool it was never offered.
    if (ctx.services?.allowTools && !ctx.services.allowTools.has(name)) return fail("tool_not_permitted", `${name} is not available in this conversation`);
    const agent = ctx.actor.slice(6);
    if (!(def.agents === "*" || def.agents.includes(agent)))
      return fail("tool_not_permitted", `Agent ${agent} may not call ${name}`);
  } else if (ctx.actor === "caregiver" && !def.ui) {
    return fail("tool_not_permitted", `${name} is not available from the app UI`);
  }

  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return fail("invalid_input", "Tool input failed validation", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }

  try {
    if (def.access === "patient") {
      ctx.patient = assertPatientAccess(ctx.db, ctx.caregiverId, ctx.patientId);
      ctx.timezone = ctx.patient.timezone || ctx.timezone;
      // Family privileges: the person (or the agent acting for them) needs the tool's permission.
      const permission = toolPermission(def);
      if (permission && !can(ctx.db, ctx.caregiverId, ctx.patientId, permission))
        return fail("permission_denied", permissionDeniedMessage(permission), { permission });
    } else if (!ctx.caregiverId) {
      return fail("forbidden", "Not signed in");
    }
    const data = await def.handler(parsed.data, ctx);
    if (def.mutates) {
      // The change is already committed. Reporting failure now would make the caller retry and
      // apply it twice, so a failed audit write is logged loudly instead of failing the call.
      let auditId = null;
      try {
        auditId = ctx.audit(`tool:${name}`, { input: parsed.data }) ?? null;
      } catch (e) {
        console.error(`[audit] could not record tool:${name} after it was applied`, e);
      }
      // Family schedule-change alerts: record the change now and dispatch on the next tick. Never throws
      // and never delays the result; anything missed here is recovered from the audit row by the job.
      emitToolChange({ db: ctx.db, name, input: parsed.data, data, ctx, auditId });
    }
    return { ok: true, data: data ?? null };
  } catch (e) {
    if (e instanceof AppError) return fail(e.code, e.message, e.details);
    console.error(`[tool ${name}]`, e);
    return fail("tool_error", "The tool failed unexpectedly. The information is unavailable, please check.");
  }
}

function fail(code, message, details) {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) } };
}
