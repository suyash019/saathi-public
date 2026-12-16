// Per-caregiver, per-patient conversation storage and caregiver memory.
// Every read and write is keyed by BOTH caregiver id and patient id, so a conversation about one
// patient can never be loaded while another patient is active.
import { plain, plainAll } from "../db/connection.js";
import { newId, nowIso, parseJson, toJson, badRequest } from "../lib/util.js";

export function getConversation(db, caregiverId, patientId, { create = false, scopeKey = "" } = {}) {
  const row = plain(
    db
      .prepare("SELECT * FROM conversations WHERE caregiver_id = ? AND patient_id = ? AND scope_key = ? ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1")
      .get(caregiverId, patientId, scopeKey),
  );
  if (row || !create) return row ?? null;
  return createConversation(db, caregiverId, patientId, null, scopeKey);
}

export function createConversation(db, caregiverId, patientId, title = null, scopeKey = "") {
  const id = newId();
  const now = nowIso();
  db.prepare("INSERT INTO conversations(id, caregiver_id, patient_id, title, created_at, updated_at, scope_key) VALUES (?,?,?,?,?,?,?)").run(id, caregiverId, patientId, title, now, now, scopeKey);
  return plain(db.prepare("SELECT * FROM conversations WHERE id = ?").get(id));
}

/** Messages of a conversation, oldest first (the last `limit`). */
export function listMessages(db, conversationId, limit = 50) {
  return plainAll(
    db
      .prepare(
        `SELECT * FROM (SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)
         ORDER BY created_at ASC`,
      )
      .all(conversationId, limit),
  ).map((m) => ({
    id: m.id,
    role: m.role,
    text: textOf(parseJson(m.content_json, [])),
    display: parseJson(m.display_json, null),
    created_at: m.created_at,
  }));
}

const textOf = (blocks) =>
  Array.isArray(blocks)
    ? blocks
        .filter((b) => b?.type === "text")
        .map((b) => b.text)
        .join("\n")
    : String(blocks ?? "");

export function appendMessage(db, conversationId, role, text, display = null) {
  const id = newId();
  // created_at must be strictly increasing within a conversation for stable ordering.
  const last = db.prepare("SELECT MAX(created_at) AS t FROM conversation_messages WHERE conversation_id = ?").get(conversationId)?.t;
  let at = nowIso();
  if (last && at <= last) at = new Date(new Date(last).getTime() + 1).toISOString();
  db.prepare("INSERT INTO conversation_messages(id, conversation_id, role, content_json, display_json, created_at) VALUES (?,?,?,?,?,?)").run(
    id,
    conversationId,
    role,
    JSON.stringify([{ type: "text", text: String(text ?? "") }]),
    toJson(display),
    at,
  );
  db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(at, conversationId);
  return { id, created_at: at };
}

/**
 * Prior turns for the model as plain text, alternating user/assistant and starting with a user turn.
 * Emergency replies are kept (they are deterministic), tool traces are not.
 */
export function historyForModel(messages, { maxMessages = 12, maxChars = 2000, maxTotal = 6000 } = {}) {
  const out = [];
  for (const m of messages.slice(-maxMessages)) {
    const content = String(m.text ?? "").slice(0, maxChars);
    if (!content.trim()) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content += `\n\n${content}`;
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== "user") out.shift();
  // The new user message is appended by the provider, so history must end with an assistant turn.
  while (out.length && out[out.length - 1].role !== "assistant") out.pop();
  // Keep whole recent exchanges. Avoid clipping a question away from its answer.
  let remaining = maxTotal;
  for (let i = out.length - 1; i >= 0; i--) {
    remaining -= out[i].content.length;
    if (remaining < 0) {
      out.splice(0, i + 1);
      if (out[0]?.role === "assistant") out.shift();
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------- caregiver memory
// Preferences ABOUT THE CAREGIVER (what to call them, voice replies). Never patient facts:
// keys are a closed list validated here.
export const MEMORY_KEYS = {
  preferred_name: (v) => typeof v === "string" && /^[\p{L}][\p{L} .'-]{0,39}$/u.test(v.trim()),
  voice_replies: (v) => v === "on" || v === "off",
  reply_length: (v) => v === "short" || v === "detailed",
  input_mode: (v) => v === "text" || v === "voice",
  language: (v) => typeof v === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(v),
};

/** Caregiver-level values (patient_id NULL) overridden by patient-specific ones. */
export function getMemory(db, caregiverId, patientId = null) {
  const rows = plainAll(
    db
      .prepare("SELECT key, value, patient_id FROM caregiver_memory WHERE caregiver_id = ? AND (patient_id IS NULL OR patient_id = ?) ORDER BY patient_id IS NOT NULL")
      .all(caregiverId, patientId ?? ""),
  );
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function setMemory(db, caregiverId, patientId, key, value) {
  const check = MEMORY_KEYS[key];
  if (!check) throw badRequest(`Unknown preference ${key}`);
  const v = String(value ?? "").trim();
  if (!check(v)) throw badRequest(`Invalid value for ${key}`);
  const now = nowIso();
  const existing = db
    .prepare("SELECT id FROM caregiver_memory WHERE caregiver_id = ? AND key = ? AND patient_id IS ?")
    .get(caregiverId, key, patientId ?? null);
  if (existing) db.prepare("UPDATE caregiver_memory SET value = ?, updated_at = ? WHERE id = ?").run(v, now, existing.id);
  else
    db.prepare("INSERT INTO caregiver_memory(id, caregiver_id, patient_id, key, value, created_at, updated_at) VALUES (?,?,?,?,?,?,?)").run(
      newId(),
      caregiverId,
      patientId ?? null,
      key,
      v,
      now,
      now,
    );
  return { key, value: v, scope: patientId ? "patient" : "caregiver" };
}
