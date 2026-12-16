// Conversation state for the active patient: history query (keyed by patient), sending messages
// with streamed progress (Server-Sent Events over POST), reset, and proposal decisions.
import { createContext, useCallback, useContext, useState } from "react";
import { useLocation } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, callTool, keys, newClientOpId } from "../../lib/api";
import type { ConversationMessage, ConversationView, ProgressEvent, TurnResult } from "./types";

export type PageContext = { path: string; label?: string; detail?: string };

// This is configuration, not a health check. The answer itself shows which path ran.
export function modelLabel(llm: ConversationView["llm"]) {
  if (!llm.available || llm.forced_rules) return "Model offline";
  return llm.mode === "apple-local" ? "On-device AI configured" : "Claude configured";
}

async function postStream(patientId: string, body: { document_ids?: string[]; text: string; mode: "text" | "voice"; page: PageContext; shortcut?: "profile" | "help" }, onProgress: (e: ProgressEvent) => void, signal?: AbortSignal): Promise<TurnResult> {
  const res = await fetch(`/api/patients/${patientId}/assistant/messages`, {
    method: "POST",
    headers: { "x-requested-with": "caregiver-app", "content-type": "application/json", accept: "text/event-stream" },
    credentials: "same-origin",
    body: JSON.stringify(body),
    signal,
  });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.includes("text/event-stream") || !res.body) {
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "http_error", data?.error?.message ?? `Request failed (${res.status})`);
    return data as TurnResult;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let result: TurnResult | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.join("\n"));
      } catch {
        continue;
      }
      if (event === "done") result = parsed as TurnResult;
      else if (event === "error") {
        const e = parsed as { code?: string; message?: string };
        throw new ApiError(500, e.code ?? "assistant_error", e.message ?? "The assistant could not answer.");
      } else onProgress({ event, data: parsed as ProgressEvent["data"] });
    }
  }
  if (!result) throw new ApiError(500, "stream_closed", "The connection closed before the assistant answered. Please try again.");
  return result;
}

// Older and current fallback replies embed the suggestion list in the spoken
// text and the sources fold as well as the buttons. Keep the original in cache.
function conversationForDisplay(view: ConversationView): ConversationView {
  const messages = view.messages.map(message => {
    const display = message.display;
    const brief = display?.brief;
    if (message.role !== "assistant" || display?.emergency || display?.card || !brief) return message;
    // Newer replies put the invitation in the lead. This UI has no suggestion buttons.
    const lead = brief.lead.replace(/ Did you mean one of these\?$/, "");
    if (lead !== brief.lead) {
      return { ...message, text: lead, display: { ...display, brief: { ...brief, lead } } };
    }
    if (!brief.lines.includes("Did you mean one of these?")) return message;
    return {
      ...message,
      text: brief.lead,
      display: { ...display, details: null, brief: { ...brief, lines: [], offer: null } },
    };
  });
  return { ...view, messages };
}

// One controller per signed-in profile keeps the inline and expanded views in sync.
export const AssistantContext = createContext<ReturnType<typeof useConversation> | null>(null);

export function useAssistant() {
  const assistant = useContext(AssistantContext);
  if (!assistant) throw new Error("Chat requires an active profile");
  return assistant;
}

export function useConversation(patientId: string) {
  const qc = useQueryClient();
  const loc = useLocation();
  const currentDoc = loc.pathname.match(/^\/documents\/([^/]+)/)?.[1];
  const docs = currentDoc ? [currentDoc] : loc.pathname === "/documents" ? new URLSearchParams(loc.search).getAll("selected").sort() : [];
  const scope = docs.join(",");
  const key = keys.patient(patientId, "assistant", scope);
  const [drafts, setDrafts] = useState<Record<string, { text: string; unsent?: string }>>({});
  const draft = drafts[scope]?.text ?? "";
  const unsent = drafts[scope]?.unsent;
  const setDraft = useCallback((next: string | ((s: string) => string)) => {
    setDrafts(prev => {
      const text = typeof next === "string" ? next : next(prev[scope]?.text ?? "");
      return { ...prev, [scope]: { ...prev[scope], text } };
    });
  }, [scope]);
  const restoreUnsent = useCallback(() => {
    setDrafts(prev => {
      const item = prev[scope];
      if (!item?.unsent) return prev;
      return { ...prev, [scope]: { text: [item.unsent, item.text].filter(Boolean).join("\n") } };
    });
  }, [scope]);
  const [progress, setProgress] = useState<string | null>(null);

  const history = {
    queryKey: key,
    queryFn: () => api<ConversationView>(`/api/patients/${patientId}/assistant/conversation${scope ? "?documents=" + encodeURIComponent(scope) : ""}`),
    staleTime: 30_000,
  };
  const conversation = useQuery({ ...history, select: conversationForDisplay });
  const maxChars = conversation.data?.max_message_chars ?? 1500;
  const tooLong = draft.trim().length > maxChars;

  const send = useMutation({
    mutationKey: key,
    mutationFn: async (vars: { text: string; mode: "text" | "voice"; page: PageContext; shortcut?: "profile" | "help" }) => {
      setProgress("Thinking");
      return postStream(patientId, { ...vars, document_ids: docs }, (e) => {
        if (e.event === "tool_call" && e.data.label) {
          const agent = e.data.agent ? ` (${e.data.agent})` : "";
          setProgress(e.data.label + agent);
        }
        if (e.event === "status" && e.data.text) setProgress(e.data.text);
      });
    },
    onMutate: async (vars) => {
      // An immediate Enter can precede the first history response. Share its
      // in-flight request and preserve the submit instead of cancelling it.
      const view = await qc.ensureQueryData(history);
      const limit = view.max_message_chars ?? 1500;
      if (vars.text.length > limit) throw new Error(`Shorten your message to ${limit} characters.`);
      await qc.cancelQueries({ queryKey: key });
      const optimistic: ConversationMessage = { id: `local-${Date.now()}`, role: "user", text: vars.text, display: { mode: vars.mode }, created_at: new Date().toISOString(), pending: true };
      qc.setQueryData<ConversationView>(key, (old) => (old ? { ...old, messages: [...old.messages, optimistic] } : old));
    },
    onSuccess: (r) => {
      qc.setQueryData<ConversationView>(key, (old) => {
        if (!old) return old;
        const msgs = old.messages.map((m) => (m.pending ? { ...m, pending: false } : m));
        const { conversation_id, message_id, created_at, ...display } = r;
        return { ...old, conversation_id, messages: [...msgs, { id: message_id, role: "assistant", text: r.answer, display, created_at }] };
      });
      // A revision also changes the status of an earlier preview in the conversation.
      if (r.proposals?.some(p => p.created_by === "agent:family_schedule")) {
        void qc.invalidateQueries({ queryKey: keys.patient(patientId) });
      } else if (r.proposals?.length || r.tool_trace?.some(t => /log|proposal|schedule|record_|remember/.test(t.name))) {
        void qc.invalidateQueries({ queryKey: keys.patient(patientId), predicate: q => q.queryKey[2] !== "assistant" });
      }
    },
    onError: (_err, vars) => {
      if (vars.mode === "text") setDrafts(prev => {
        const current = prev[scope];
        if (!current?.text) return { ...prev, [scope]: { ...current, text: vars.text } };
        if (current.text.trim() === vars.text) return prev;
        return { ...prev, [scope]: { ...current, unsent: vars.text } };
      });
      qc.setQueryData<ConversationView>(key, old => old && { ...old, messages: old.messages.filter(m => !m.pending) });
      void qc.invalidateQueries({ queryKey: key });
    },
    onSettled: () => { setProgress(null); },
  });

  const reset = useMutation({
    mutationFn: () => api(`/api/patients/${patientId}/assistant/reset`, { method: "POST", body: { document_ids: docs } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const decide = useCallback(
    async (proposalId: string, approve: boolean) => {
      await callTool(patientId, approve ? "apply_schedule_proposal" : "reject_schedule_proposal", { proposal_id: proposalId });
      await qc.invalidateQueries({ queryKey: keys.patient(patientId) });
    },
    [patientId, qc],
  );

  const act = useCallback(
    async (tool: string, taskIds: string[], reason?: string) => {
      // Only the task actions a decision can offer; anything else is ignored.
      if (!["skip_task", "carry_forward_task", "mark_task_missed"].includes(tool)) throw new Error("That action isn't available here.");
      let pending = false;
      for (const id of taskIds) {
        const result = await callTool<{proposal_id?:string}>(patientId, tool, { task_id: id, ...(reason && tool !== "carry_forward_task" ? { reason } : {}) }, { clientOpId: newClientOpId() });
        pending ||= Boolean(result.proposal_id);
      }
      await qc.invalidateQueries({ queryKey: keys.patient(patientId) });
      return pending ? "Sent for parent review. The calendar is unchanged." : "Saved to the family plan.";
    },
    [patientId, qc],
  );

  const remember = useCallback(
    (k: string, value: string) => callTool(patientId, "remember_caregiver_preference", { key: k, value }).catch(() => undefined),
    [patientId],
  );

  const busy = send.isPending || reset.isPending || Boolean(progress);
  return { conversation, send, reset, progress, scope, documentCount: docs.length, draft, setDraft, decide, act, remember,
    busy, maxChars, tooLong, unsent, restoreUnsent };
}
