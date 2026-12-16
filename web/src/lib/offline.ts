// Offline support for the caregiver app.
//
// - The server's offline bundle (today + 7 days of schedule, medications and instructions,
//   emergency contacts, exercises, essential facts) is cached in IndexedDB per patient.
// - Everything cached that contains patient information is encrypted with AES-GCM (WebCrypto)
//   using a per-session key from GET /api/offline/key. The key is imported as non-extractable and
//   held only in memory; it is derived from the server-side session, so once the caregiver signs
//   out the cached data can no longer be decrypted, and it is wiped on the next start.
// - Actions taken offline (task completion, medication status) are queued with a client_op_id and
//   replayed through callTool(..., { clientOpId }) when the connection returns. The server's
//   client_operations ledger and medication_events uniqueness prevent duplicates. If the server
//   reports a conflict (the record changed meanwhile) the server record is kept and the caregiver
//   is told.
import { useSyncExternalStore } from "react";
import { createStore, get, set, del, keys as idbKeys, clear } from "idb-keyval";
import { api, callTool, ApiError, newClientOpId } from "./api";

const store = createStore("saathi-offline", "kv");
const META = "meta";
const QUEUE = "queue";
const bundleKey = (patientId: string) => `bundle:${patientId}`;
const PREFETCH_EVERY_MS = 15 * 60_000;

// ---------------------------------------------------------------- types
export type OfflineTask = {
  id: string;
  category: string;
  title: string;
  description: string | null;
  start_at: string;
  duration_minutes: number;
  constraint_type: string;
  status: string;
  linked_table: string | null;
  linked_id: string | null;
  instructions: string | null;
  version: number;
};
export type OfflineBundle = {
  version: number;
  generated_at: string;
  window: { start: string; end: string; timezone: string };
  patient: {
    id: string;
    display_name: string;
    preferred_name: string | null;
    dob: string | null;
    sex: string | null;
    pronouns: string | null;
    language: string | null;
    phone: string | null;
    address: unknown;
    living_situation: string | null;
    code_status: string | null;
    medication_role: string | null;
  };
  allergies: { id: string; substance: string; category: string; reaction: string | null; severity: string | null; record_status: string }[];
  dietary_restrictions: { id: string; kind: string; description: string; record_status: string }[];
  conditions: { id: string; name: string; clinical_status: string | null; record_status: string }[];
  safety_precautions: { id: string; precaution: string; category: string | null; details: string | null; record_status: string }[];
  emergency_contacts: { id: string; name: string; relationship: string | null; phone: string | null; alt_phone: string | null; email: string | null; is_healthcare_proxy: number; record_status: string }[];
  providers: { id: string; name: string; role: string | null; organization: string | null; phone: string | null; record_status: string }[];
  medications: {
    id: string;
    name: string;
    strength: string | null;
    dose: string | null;
    route: string | null;
    frequency_text: string | null;
    sig: string | null;
    food_instructions: string | null;
    special_instructions: string | null;
    prn: boolean;
    prn_indication: string | null;
    record_status: string;
    schedules: { time_of_day: string | null; meal_anchor: string | null; anchor_offset_minutes: number | null; days_of_week: number[] | null; dose_text: string | null }[];
  }[];
  exercises: { id: string; name: string; description: string | null; sets: number | null; reps: number | null; hold_seconds: number | null; duration_minutes: number | null; times_per_day: number | null; assistance: string | null; equipment: string | null; precautions: string | null; instructions: string | null; record_status: string }[];
  open_discrepancies: { id: string; entity_type: string; description: string; severity: string }[];
  schedule: OfflineTask[];
  note: string;
};
export type QueuedAction = { clientOpId: string; patientId: string; tool: string; input: Record<string, unknown>; label: string; queuedAt: string };
export type OfflineNotice = { id: string; kind: "conflict" | "failed" | "sent" | "lost"; message: string; at: string };
export type OfflineState = {
  online: boolean;
  ready: boolean;
  syncing: boolean;
  lastSynced: Record<string, string>;
  queue: QueuedAction[];
  notices: OfflineNotice[];
  error: string | null;
};
type Meta = { keyId: string | null; caregiverId: string | null; lastSynced: Record<string, string> };
type Sealed = { v: 1; keyId: string; iv: Uint8Array; ct: ArrayBuffer };

// ---------------------------------------------------------------- tiny store
let state: OfflineState = {
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  ready: false,
  syncing: false,
  lastSynced: {},
  queue: [],
  notices: [],
  error: null,
};
const listeners = new Set<() => void>();
function setState(patch: Partial<OfflineState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export const getOfflineState = () => state;
export function subscribeOffline(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
export function useOfflineState(): OfflineState {
  return useSyncExternalStore(subscribeOffline, getOfflineState, getOfflineState);
}

function notice(kind: OfflineNotice["kind"], message: string) {
  const n = { id: newClientOpId(), kind, message, at: new Date().toISOString() };
  setState({ notices: [n, ...state.notices].slice(0, 20) });
}
export function dismissNotice(id: string) {
  setState({ notices: state.notices.filter((n) => n.id !== id) });
}

// ---------------------------------------------------------------- session key + sealing
type KeyInfo = { key: CryptoKey; keyId: string; caregiverId: string };
let keyPromise: Promise<KeyInfo> | null = null;

function sessionKey(): Promise<KeyInfo> {
  keyPromise ??= (async () => {
    const r = await api<{ key: string; key_id: string; caregiver_id: string }>("/api/offline/key");
    const raw = Uint8Array.from(atob(r.key), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    raw.fill(0);
    return { key, keyId: r.key_id, caregiverId: r.caregiver_id };
  })().catch((e) => {
    keyPromise = null;
    throw e;
  });
  return keyPromise;
}

async function seal(name: string, value: unknown): Promise<Sealed> {
  const { key, keyId } = await sessionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(value));
  // The record name is authenticated (AAD) so a ciphertext cannot be swapped between records.
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, key, data);
  return { v: 1, keyId, iv, ct };
}

async function unseal<T>(name: string, sealed: Sealed | undefined): Promise<T | null> {
  if (!sealed || sealed.v !== 1) return null;
  const { key, keyId } = await sessionKey();
  if (sealed.keyId !== keyId) return null; // sealed in another session: unreadable by design
  try {
    const iv = new Uint8Array(sealed.iv);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, key, sealed.ct);
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  } catch {
    return null;
  }
}

async function readMeta(): Promise<Meta> {
  return ((await get(META, store)) as Meta | undefined) ?? { keyId: null, caregiverId: null, lastSynced: {} };
}
async function writeMeta(patch: Partial<Meta>) {
  const next = { ...(await readMeta()), ...patch };
  await set(META, next, store);
  return next;
}

// ---------------------------------------------------------------- init / clear
let initPromise: Promise<void> | null = null;

/** Load the queue and sync metadata; wipe anything sealed by a previous session. Safe to call repeatedly. */
export function initOffline(): Promise<void> {
  initPromise ??= (async () => {
    try {
      const meta = await readMeta();
      setState({ lastSynced: meta.lastSynced ?? {} });
      const k = await sessionKey();
      if (meta.keyId && meta.keyId !== k.keyId) {
        // Cached data from an earlier sign-in (or another caregiver) cannot be decrypted: remove it.
        const sealedQueue = (await get(QUEUE, store)) as Sealed | undefined;
        await clear(store);
        if (sealedQueue) notice("lost", "Offline changes saved during an earlier sign-in could not be sent and were removed. Please check today's records.");
        await writeMeta({ keyId: k.keyId, caregiverId: k.caregiverId, lastSynced: {} });
        setState({ lastSynced: {}, queue: [] });
      } else {
        if (!meta.keyId) await writeMeta({ keyId: k.keyId, caregiverId: k.caregiverId });
        const queue = (await unseal<QueuedAction[]>(QUEUE, (await get(QUEUE, store)) as Sealed | undefined)) ?? [];
        setState({ queue });
      }
      setState({ ready: true, error: null });
    } catch (e) {
      initPromise = null;
      setState({ ready: false, error: e instanceof Error ? e.message : "Offline storage unavailable" });
    }
  })();
  return initPromise;
}

/** Remove every cached bundle and queued action and forget the key (sign-out, "clear offline data"). */
export async function clearOfflineData() {
  try {
    await clear(store);
  } catch {
    /* storage unavailable */
  }
  keyPromise = null;
  initPromise = null;
  setState({ lastSynced: {}, queue: [], notices: [], ready: false });
}

/** Keep only the active patient's bundle (called when the caregiver switches profiles). Queued actions are kept. */
export async function keepOnlyPatient(patientId: string) {
  const all = (await idbKeys(store)) as string[];
  const remove = all.filter((k) => typeof k === "string" && k.startsWith("bundle:") && k !== bundleKey(patientId));
  for (const k of remove) await del(k, store);
  const meta = await readMeta();
  const lastSynced = Object.fromEntries(Object.entries(meta.lastSynced ?? {}).filter(([pid]) => pid === patientId));
  await writeMeta({ lastSynced });
  setState({ lastSynced });
}

// ---------------------------------------------------------------- bundle
export async function prefetchBundle(patientId: string): Promise<OfflineBundle> {
  await initOffline();
  const bundle = await api<OfflineBundle>(`/api/patients/${patientId}/offline-bundle`);
  await set(bundleKey(patientId), await seal(bundleKey(patientId), bundle), store);
  const meta = await readMeta();
  const lastSynced = { ...(meta.lastSynced ?? {}), [patientId]: bundle.generated_at };
  await writeMeta({ lastSynced });
  setState({ lastSynced });
  return bundle;
}

export async function readCachedBundle(patientId: string): Promise<OfflineBundle | null> {
  try {
    await initOffline();
    return await unseal<OfflineBundle>(bundleKey(patientId), (await get(bundleKey(patientId), store)) as Sealed | undefined);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- queue
async function persistQueue(queue: QueuedAction[]) {
  setState({ queue });
  if (queue.length) await set(QUEUE, await seal(QUEUE, queue), store);
  else await del(QUEUE, store);
}

/** A network failure (as opposed to the server rejecting the request). */
export function isNetworkError(e: unknown) {
  return e instanceof TypeError || (e instanceof ApiError && [0, 502, 503, 504].includes(e.status));
}

/**
 * Run a tool now, or queue it if the device is offline. Use for actions that must not be lost
 * (task completion, medication status). Returns { status: 'done', data } or { status: 'queued' }.
 */
export async function performOrQueue<T = unknown>(patientId: string, tool: string, input: Record<string, unknown>, label: string): Promise<{ status: "done"; data: T } | { status: "queued"; clientOpId: string }> {
  const clientOpId = newClientOpId();
  if (navigator.onLine) {
    try {
      return { status: "done", data: await callTool<T>(patientId, tool, input, { clientOpId }) };
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  await initOffline();
  await persistQueue([...state.queue, { clientOpId, patientId, tool, input, label, queuedAt: new Date().toISOString() }]);
  return { status: "queued", clientOpId };
}

/** Send queued actions in order. Stops at the first network failure; conflicts keep the server record. */
export async function replayQueue(): Promise<{ sent: number; conflicts: number; failed: number }> {
  const result = { sent: 0, conflicts: 0, failed: 0 };
  if (state.syncing || !navigator.onLine || !state.queue.length) return result;
  setState({ syncing: true });
  let queue = [...state.queue];
  try {
    for (const action of [...queue]) {
      try {
        await callTool(action.patientId, action.tool, action.input, { clientOpId: action.clientOpId });
        result.sent++;
      } catch (e) {
        if (isNetworkError(e)) break;
        if (e instanceof ApiError && (e.status === 409 || e.code === "conflict" || e.code === "version_conflict")) {
          result.conflicts++;
          notice("conflict", `${action.label}: not applied because the record changed on the server while you were offline. The server's version was kept; please check it.`);
        } else {
          result.failed++;
          notice("failed", `${action.label}: could not be saved (${e instanceof Error ? e.message : "rejected"}). Please enter it again.`);
        }
      }
      queue = queue.filter((a) => a.clientOpId !== action.clientOpId);
      await persistQueue(queue);
    }
    if (result.sent) notice("sent", `${result.sent} offline change${result.sent === 1 ? "" : "s"} saved to the server.`);
  } finally {
    setState({ syncing: false });
  }
  return result;
}

// ---------------------------------------------------------------- lifecycle
/**
 * Start offline syncing for the active patient: track connectivity, replay the queue when back
 * online, prefetch the bundle now and every 15 minutes. Returns a cleanup function.
 */
export function startOfflineSync(patientId: string, onSynced?: () => void) {
  let disposed = false;
  const sync = async () => {
    if (disposed || !navigator.onLine) return;
    try {
      await initOffline();
      await replayQueue();
      await prefetchBundle(patientId);
      setState({ error: null });
      onSynced?.();
    } catch (e) {
      if (!isNetworkError(e)) setState({ error: e instanceof Error ? e.message : "Offline sync failed" });
    }
  };
  const goOnline = () => {
    setState({ online: true });
    void sync();
  };
  const goOffline = () => setState({ online: false });
  window.addEventListener("online", goOnline);
  window.addEventListener("offline", goOffline);
  setState({ online: navigator.onLine });
  void initOffline().then(() => keepOnlyPatient(patientId)).catch(() => {}).then(sync);
  const timer = window.setInterval(sync, PREFETCH_EVERY_MS);
  return () => {
    disposed = true;
    window.removeEventListener("online", goOnline);
    window.removeEventListener("offline", goOffline);
    window.clearInterval(timer);
  };
}

/** Sync now (button). */
export async function syncNow(patientId: string) {
  await initOffline();
  await replayQueue();
  return prefetchBundle(patientId);
}
