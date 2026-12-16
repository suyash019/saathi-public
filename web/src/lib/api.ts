// HTTP client for the Saathi API. All state-changing calls send the CSRF header.
// Patient-scoped data must always be fetched with the patient id in the query key (see keys below).

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Options = { method?: string; body?: unknown; clientOpId?: string; signal?: AbortSignal };

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = { "x-requested-with": "caregiver-app" };
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  if (opts.clientOpId) headers["x-client-op-id"] = opts.clientOpId;
  const res = await fetch(path, { method: opts.method ?? (body ? "POST" : "GET"), headers, body, credentials: "same-origin", signal: opts.signal });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, err.code ?? "http_error", err.message ?? `Request failed (${res.status})`, err.details);
  }
  return data as T;
}

/** Result shape of every tool call. */
export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } };

/**
 * Call a validated server tool as the signed-in caregiver for one patient.
 * Throws ApiError on failure so React Query surfaces it.
 */
export async function callTool<T = any>(patientId: string, name: string, input: Record<string, unknown> = {}, opts: { clientOpId?: string } = {}): Promise<T> {
  const r = await api<ToolResult<T>>(`/api/patients/${patientId}/tools/${name}`, { method: "POST", body: input, clientOpId: opts.clientOpId });
  if (!r.ok) throw new ApiError(422, r.error.code, r.error.message, r.error.details);
  return r.data;
}

/** Query keys always start with the patient id so caches never mix patients. */
export const keys = {
  me: ["me"] as const,
  patients: ["patients"] as const,
  status: ["system-status"] as const,
  patient: (pid: string, ...rest: unknown[]) => ["patient", pid, ...rest] as const,
};

export const newClientOpId = () => crypto.randomUUID();

// ---- Shared types
export type Citation = {
  citation_id: string;
  document_id: string | null;
  filename: string | null;
  document_title?: string | null;
  page: number | null;
  quote: string;
  verified: boolean;
  url: string | null;
  /** The label the server shows, e.g. "Family note from Grandma, today 7:10 AM". */
  source?: string | null;
  caregiver_log_id?: string | null;
};
export type RecordStatus = "active" | "needs_review" | "conflict" | "superseded" | "inactive";
export type Me = { private_demo?: boolean; linked_rehearsal?: boolean; caregiver: { id: string; email: string; name: string; timezone: string; phone: string | null }; active_patient_id: string | null; clock?: { offset_ms: number; sample: boolean };
  /** App admin, decided by the server on every request (live Google sign-in + ADMIN_EMAILS). */
  is_admin?: boolean;
};
export type PatientSummary = {
  id: string;
  display_name: string;
  preferred_name: string | null;
  dob: string | null;
  avatar_color: string | null;
  onboarding_status: "new" | "ingesting" | "ready";
  timezone: string;
  /** A private copy of the demo child made with "Use synthetic data" (fictional; can be reset in Settings). */
  synthetic_demo?: boolean;
  document_count: number;
  open_discrepancies: number;
  /** caregiver_patients.role for the signed-in person: 'parent', 'family_caregiver', 'primary_caregiver', ... */
  care_role?: string | null;
  permissions?: string[] | null;
  medication_role?: "reminder" | "assist" | "administer" | null;
};
