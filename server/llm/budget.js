// Model cost caps for Ask Saathi: per-call output and input budgets, an agent turn cap, a timeout, one
// question in flight per person, an hourly cap on top of the daily caps, and a daily spend estimate that
// switches everyone to the rules path until midnight. Every limit is an env setting with a safe default.
// Logs carry token counts and an estimated cost, never message text.

const num = (k, d) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};

export const limits = () => ({
  maxOutputTokens: num("SAATHI_MODEL_MAX_OUTPUT_TOKENS", 800),
  inputTokenBudget: num("SAATHI_MODEL_INPUT_TOKEN_BUDGET", 12000),
  maxTurns: num("SAATHI_MODEL_MAX_TURNS", 6),
  timeoutMs: num("SAATHI_MODEL_TIMEOUT_MS", 30000),
  familyTimeoutMs: num("SAATHI_FAMILY_MODEL_TIMEOUT_MS", 15000),
  turnsPerHour: num("SAATHI_MODEL_TURNS_PER_HOUR", 150),
  dailyUsd: num("SAATHI_MODEL_DAILY_USD", 3),
  maxMessageChars: num("SAATHI_MAX_MESSAGE_CHARS", 1500),
  // Estimated $ per million tokens (Claude Sonnet 5.5 list prices; set yours if they differ).
  price: {
    input: num("SAATHI_PRICE_INPUT_PER_MTOK", 2),
    output: num("SAATHI_PRICE_OUTPUT_PER_MTOK", 10),
    cacheRead: num("SAATHI_PRICE_CACHE_READ_PER_MTOK", 0.1),
    cacheWrite: num("SAATHI_PRICE_CACHE_WRITE_PER_MTOK", 2.5),
  },
});

// ---------------------------------------------------------------- input budget
/** Rough token estimate (about 4 characters per token). */
export const estimateTokens = (value) => Math.ceil((typeof value === "string" ? value : JSON.stringify(value ?? "")).length / 4);

/**
 * Keep the messages under the input budget without touching the system prompt (the safety
 * instructions travel there): drop the oldest history turns first, then shorten tool results, oldest
 * first. The current question and the tool_use/tool_result pairing are always kept.
 * @param {object[]} messages  [...history, current user message, ...agent turns]
 * @param {number} historyCount  how many leading messages are earlier conversation
 */
export function fitMessages(messages, historyCount, budget = limits().inputTokenBudget) {
  const out = messages.map((m) => ({ ...m }));
  let history = historyCount;
  const total = () => out.reduce((n, m) => n + estimateTokens(m.content), 0);
  // Earlier turns go in pairs, so the conversation still starts with the person.
  while (total() > budget && history >= 2) {
    out.splice(0, 2);
    history -= 2;
  }
  if (history === 1 && total() > budget) out.splice(0, 1), (history = 0);
  // Then tool results, oldest first, down to a short head.
  for (const keep of [2000, 600, 200]) {
    for (const m of out) {
      if (total() <= budget) return out;
      if (!Array.isArray(m.content)) continue;
      m.content = m.content.map((b) =>
        b.type === "tool_result" && typeof b.content === "string" && b.content.length > keep ? { ...b, content: `${b.content.slice(0, keep)}\n[shortened to fit the budget]` } : b,
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------- spend
let day = "";
let spentUsd = 0;
const today = () => new Date().toISOString().slice(0, 10);
const rollDay = () => {
  if (day !== today()) (day = today()), (spentUsd = 0);
};

/** Estimated cost of one call's usage, in dollars. */
export function costOf(usage = {}) {
  const p = limits().price;
  return ((usage.input_tokens ?? 0) * p.input + (usage.output_tokens ?? 0) * p.output + (usage.cache_read_input_tokens ?? 0) * p.cacheRead + (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6;
}

/** Record one call: tokens and estimated cost go to the log (no message text). */
export function recordUsage(usage, { model = null, agent = null } = {}) {
  rollDay();
  const usd = costOf(usage);
  spentUsd += usd;
  const line = {
    event: "model_call",
    agent,
    model,
    input_tokens: usage?.input_tokens ?? 0,
    output_tokens: usage?.output_tokens ?? 0,
    cache_read_tokens: usage?.cache_read_input_tokens ?? 0,
    cache_write_tokens: usage?.cache_creation_input_tokens ?? 0,
    est_usd: Number(usd.toFixed(5)),
    day_est_usd: Number(spentUsd.toFixed(4)),
  };
  if (process.env.NODE_ENV !== "test" && !process.env.SAATHI_QUIET_MODEL_LOG) console.log(JSON.stringify(line));
  return line;
}

export const spentToday = () => (rollDay(), spentUsd);
export const overDailySpend = () => spentToday() >= limits().dailyUsd;
export const SPEND_REASON = "today's AI spending limit is reached until midnight";

// ---------------------------------------------------------------- hourly cap and one question at a time
let hourKey = "";
let hourTurns = 0;
/** Take one model turn from the global hourly cap; false when it is used up. */
export function takeHourlyTurn(now = new Date()) {
  const key = now.toISOString().slice(0, 13);
  if (key !== hourKey) (hourKey = key), (hourTurns = 0);
  if (hourTurns >= limits().turnsPerHour) return false;
  hourTurns += 1;
  return true;
}

const inFlight = new Set();
/** One model call at a time per person: returns a release function, or null when one is already running. */
export function claimInFlight(caregiverId) {
  if (inFlight.has(caregiverId)) return null;
  inFlight.add(caregiverId);
  return () => inFlight.delete(caregiverId);
}

// ---------------------------------------------------------------- model-backed app tools
// Meal checks, substitutions and meal plans call the model from the app (not Ask Saathi). Each person
// gets a daily allowance (UTC day); their spend also counts toward the daily dollar cap above.
const toolCalls = new Map();
let toolDay = "";
export const MODEL_TOOLS = new Set(["check_meal_compatibility", "suggest_ingredient_substitutions", "generate_meal_plan", "replace_meals", "make_meal_quicker"]);
export function takeToolModelCall(caregiverId, now = new Date()) {
  const d = now.toISOString().slice(0, 10);
  if (d !== toolDay) (toolDay = d), toolCalls.clear();
  const max = num("SAATHI_MODEL_TOOL_CALLS_PER_PERSON_PER_DAY", 30);
  const used = toolCalls.get(caregiverId) ?? 0;
  if (used >= max) return false;
  toolCalls.set(caregiverId, used + 1);
  return true;
}

/** Test helper: reset counters. */
export function resetBudgetForTests() {
  toolCalls.clear();
  toolDay = "";
  day = "";
  spentUsd = 0;
  hourKey = "";
  hourTurns = 0;
  inFlight.clear();
}
