import type { Citation } from "../../lib/api";

export type ToolTraceItem = { name: string; ok: boolean; summary: string };

export type Proposal = {
  id: string;
  status: "pending" | "applied" | "rejected" | "expired" | "superseded" | string;
  reason: string | null;
  created_by?: string;
  /** The person whose request this was, with their role on this child. */
  requested_by?: { name: string; role: string | null; role_label: string | null } | null;
  operations: unknown[];
  validation?: { blocking?: { message?: string }[]; warnings?: { message?: string }[]; [k: string]: unknown } | null;
  summary?: string[];
  created_at?: string;
};

export type Decision = { question: string; options: { label: string; tool: string | null; task_ids: string[]; reason?: string }[] };

export type EmergencyInfo = { kind: string; level: "emergency" | "urgent"; label: string; conditional: boolean; spoken: string };

/** Break-glass after a medicine, allergy or safety-rule refusal: who to reach, as recorded. */
export type Escalate = {
  kind: "fixed_medicine" | "fixed_allergy" | "fixed_safety" | "obvious_danger";
  contacts: { name: string; relationship: string | null; phone: string; tel: string }[];
  reach_note: { text: string; from: string | null; source: string | null } | null;
  show_911: boolean;
  request: string;
  /** A text from the record only, filled into the first contact's Text button. */
  draft?: string | null;
};

/** The answer split into labelled parts, all taken from the child's records. */
export type AnswerCardData = {
  answer: string;
  evidence: { text: string; from: string | null; source: string | null; citation: Citation | null }[];
  method: string;
  gaps: string[];
  ask: { text: string; from: string | null; source: string | null } | null;
  more: string | null;
  /** Published general guidance (never the family's rule), when the notes don't cover the question. */
  guidance?: { line: string; tips: string[]; source: { title: string; publisher: string; url: string } } | null;
  /** A text the caregiver can send themselves. */
  draft?: { to: { name: string; relationship: string | null; tel: string }; text: string } | null;
  /** Heading for the evidence list: "Worth knowing" when it is context rather than the answer. */
  evidence_label?: string | null;
};

/** The answer in one sentence, up to two supporting lines and at most one offer (60 words max). */
export type Brief = { lead: string; lines: string[]; offer: string | null; label?: string | null; agenda?: boolean };

export type AssistantDisplay = {
  answer: string;
  brief?: Brief | null;
  /** Everything under the fold ("Why / sources"). */
  details?: string | null;
  citations: Citation[];
  tool_trace: ToolTraceItem[];
  proposals: Proposal[];
  provider: string;
  model?: string | null;
  used_fallback: boolean;
  fallback_reason?: string;
  /** Said under the answer when the rules path stood in for the model, or safety mode is on. */
  notice?: string;
  emergency?: EmergencyInfo;
  escalate?: Escalate;
  card?: AnswerCardData | null;
  decision?: Decision | null;
  /** An outing fell through: the client shows the alternatives board for this calendar item. */
  alternatives?: {
    task_id: string;
    title: string;
    option_id?: string;
    by_child?: boolean;
    /** The adult taking them can't come: picture choices are things to do at home. */
    escort_unavailable?: boolean;
    /** The two picture cards to show inline; tapping one is the child's choice. */
    choices?: { id: string; kind: "venue" | "home" | "rest"; label: string; emoji: string }[];
  } | null;
  /** "Did you mean": the closest topics, tasks and notes, when nothing answered the question. */
  did_you_mean?: string[] | null;
  /** Next questions to ask, from the child's own schedule and notes. */
  suggestions?: string[] | null;
  mode?: "text" | "voice";
};

export type ConversationMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  display: (Partial<AssistantDisplay> & { mode?: string; page?: unknown }) | null;
  created_at: string;
  pending?: boolean;
};

export type ConversationView = {
  max_message_chars?: number;
  conversation_id: string | null;
  messages: ConversationMessage[];
  llm: { mode: "api" | "claude-code" | "mock" | string; available: boolean; forced_rules?: boolean };
  /** Suggested questions from the child's own schedule and notes (family accounts). */
  suggestions?: string[] | null;
  photo_text?: boolean;
  speech: SpeechStatus;
  caregiver_preferences: Record<string, string>;
};

export type SpeechStatus = { provider: "google" | "browser" | "local"; server_transcription: boolean; server_synthesis: boolean; note: string };

export type TurnResult = AssistantDisplay & { conversation_id: string; message_id: string; created_at: string };

export type ProgressEvent = { event: string; data: { name?: string; label?: string; ok?: boolean; text?: string; agent?: string | null } };
