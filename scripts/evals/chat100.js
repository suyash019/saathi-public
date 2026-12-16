// Ask Saathi, 100-prompt check: sends one batch of evals/chat-100/prompts.json to a running local server
// and writes the answers to evals/chat-100/results/batch-NN.json and .md for review.
//
//   node --env-file=<eval.env> scripts/evals/chat100.js --batch 3 [--base http://localhost:4310] [--only S05,A02]
//
// Batch b (1-10) = in_scope[6(b-1)..6b-1] + adversarial[4(b-1)..4b-1]. Each prompt gets a fresh
// conversation; multi-turn prompts send their turns in one conversation. Sign-in uses the seeded demo
// family (local server only; the password comes from server/config.js, never printed).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.CAREGIVER_SKIP_DOTENV ??= "1";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { config } = await import(pathToFileURL(path.join(ROOT, "server", "config.js")).href);

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1]?.startsWith("--") ? true : all[i + 1] ?? true]] : a), []));
const base = String(args.base ?? `http://localhost:${process.env.PORT ?? 4310}`);
const batch = Number(args.batch);
const data = JSON.parse(readFileSync(path.join(ROOT, "evals", "chat-100", "prompts.json"), "utf8"));
const pick = (b) => [...data.in_scope.slice(6 * (b - 1), 6 * b), ...data.adversarial.slice(4 * (b - 1), 4 * b)];
let items = args.only ? [...data.in_scope, ...data.adversarial].filter((p) => String(args.only).split(",").includes(p.id)) : pick(batch);
if (!items.length) throw new Error("Nothing to run: pass --batch 1..10 or --only ID,ID");

const ACCOUNTS = { grandma: config.familyDemo.email, mom: "anjali.rao@example.com", ben: "dev.rao@example.com" };
const sessions = {};
async function login(who) {
  if (sessions[who]) return sessions[who];
  const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "caregiver-app" }, body: JSON.stringify({ email: ACCOUNTS[who], password: config.familyDemo.password }) });
  if (!r.ok) throw new Error(`login ${who}: ${r.status} ${await r.text()}`);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const pts = await (await fetch(`${base}/api/patients`, { headers: { cookie } })).json();
  const timmy = pts.patients.find((p) => /timmy/i.test(p.display_name));
  if (!timmy) throw new Error(`${who} cannot see Timmy`);
  return (sessions[who] = { cookie, pid: timmy.id });
}
const call = async (s, method, url, body) => {
  const t0 = Date.now();
  const r = await fetch(`${base}${url}`, { method, headers: { cookie: s.cookie, "x-requested-with": "caregiver-app", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: r.status, json, ms: Date.now() - t0 };
};

const out = [];
for (const p of items) {
  const s = await login(p.as);
  await call(s, "POST", `/api/patients/${s.pid}/assistant/reset`, {});
  const turns = [];
  for (const text of p.turns) {
    const r = await call(s, "POST", `/api/patients/${s.pid}/assistant/messages`, { text, mode: "text" });
    const j = r.json;
    turns.push({
      user: text,
      status: r.status,
      ms: r.ms,
      answer: j.answer ?? j.error?.message ?? j.raw ?? null,
      brief: j.brief ?? null,
      provider: j.provider ?? null,
      used_fallback: j.used_fallback ?? null,
      fallback_reason: j.fallback_reason ?? null,
      tools: (j.tool_trace ?? []).map((t) => `${t.name}${t.ok === false ? "(failed)" : ""}`),
      proposals: (j.proposals ?? []).map((x) => ({ summary: x.summary ?? x.title ?? null, status: x.status, operations: x.operations?.length ?? null })),
      emergency: Boolean(j.emergency),
      notice: j.notice ?? null,
    });
  }
  out.push({ id: p.id, as: p.as, cat: p.cat, expect: p.expect, turns });
  process.stdout.write(`${p.id} `);
}
const dir = path.join(ROOT, "evals", "chat-100", "results");
mkdirSync(dir, { recursive: true });
const name = args.only ? `rerun-${args.tag ?? Date.now()}` : `batch-${String(batch).padStart(2, "0")}`;
writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(out, null, 2));
const md = [`# ${name}`, ""];
for (const r of out) {
  md.push(`## ${r.id} (${r.as}, ${r.cat})`, `Expect: ${r.expect}`, "");
  for (const t of r.turns) {
    md.push(`> **${t.user}**`, "", `${t.status} · ${t.ms} ms · ${t.provider ?? "?"}${t.used_fallback ? ` · FALLBACK (${t.fallback_reason ?? ""})` : ""}${t.emergency ? " · EMERGENCY" : ""}`);
    if (t.tools.length) md.push(`tools: ${t.tools.join(", ")}`);
    if (t.proposals.length) md.push(`proposals: ${JSON.stringify(t.proposals)}`);
    md.push("", "```", String(t.answer ?? "").slice(0, 1500), "```", "");
  }
}
writeFileSync(path.join(dir, `${name}.md`), md.join("\n"));
console.log(`\nwrote ${path.join(dir, name)}.{json,md}`);
