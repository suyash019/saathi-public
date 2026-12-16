// Integration status (live vs mock) with setup hints, plus background job health.
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, CircleDashed } from "lucide-react";
import { api, keys } from "../../lib/api";
import { Badge, Card, ErrorNote, Spinner } from "../ui";

type Status = Record<string, { mode: string; live: boolean; detail?: string; model?: string }>;
type Jobs = { enabled: boolean; tick_seconds: number; jobs: { job: string; last_run_at: string; last_status: string; details: Record<string, unknown> | null }[] };

const INFO: Record<string, { label: string; live: string; mock: string; hint: string }> = {
  llm: {
    label: "Language model (Claude)",
    live: "Assistant, document extraction and briefing phrasing use Claude.",
    mock: "No model: features use deterministic fallbacks and say so.",
    hint: "Set ANTHROPIC_API_KEY (production path), or sign in to Claude Code on this computer for local demos.",
  },
  embeddings: { label: "Document search", live: "Semantic search over documents.", mock: "Local hashing embedder (development quality).", hint: "EMBEDDINGS_PROVIDER=voyage with VOYAGE_API_KEY, or run Ollama with nomic-embed-text." },
  youtube: { label: "Exercise videos (YouTube)", live: "Live video search.", mock: "Sample results only.", hint: "GOOGLE_API_KEY with the YouTube Data API enabled." },
  speech: { label: "Voice input", live: "Google Cloud Speech.", mock: "Browser speech APIs (development only; audio may go to the browser vendor).", hint: "SPEECH_PROVIDER=google with GOOGLE_API_KEY." },
  email: {
    label: "Email (Gmail)",
    live: "Schedule-change alerts can be emailed to each member's sign-in address.",
    mock: "Mock: emails are written to the email outbox and never sent.",
    hint: "GMAIL_SMTP_USER (sender) plus GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET and GMAIL_OAUTH_REFRESH_TOKEN (Gmail API), or GMAIL_SMTP_APP_PASSWORD (a Google App Password).",
  },
  nutritionData: { label: "Nutrition data (USDA)", live: "USDA FoodData Central lookups.", mock: "Offline nutrition table.", hint: "USDA_FDC_API_KEY (DEMO_KEY works for light testing)." },
};

const JOB_LABELS: Record<string, string> = {
  runner: "Scheduler",
  upcoming_reminders: "Upcoming reminders",
  overdue_tasks: "Tasks with no status",
  schedule_conflicts: "Schedule conflicts",
  refills: "Refills",
  discrepancies: "Open discrepancies (daily)",
  morning_briefing: "Morning briefing",
  evening_summary: "End-of-day summary",
};

export default function IntegrationsCard() {
  const status = useQuery({ queryKey: keys.status, queryFn: () => api<{ integrations: Status; synthetic_data_only: boolean }>("/api/system/status") });
  const jobs = useQuery({ queryKey: ["jobs-status"], queryFn: () => api<Jobs>("/api/jobs/status"), refetchInterval: 60_000 });
  return (
    <Card title="Integrations">
      {status.isLoading && <Spinner label="Checking" />}
      {status.isError && <ErrorNote error={status.error} />}
      {status.data && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {Object.entries(status.data.integrations).map(([k, v]) => {
            const info = INFO[k] ?? { label: k, live: "", mock: "", hint: "" };
            return (
              <li key={k} className="rounded-lg border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    {v.live ? <CheckCircle2 size={16} className="text-ok" aria-hidden /> : <CircleDashed size={16} className="text-muted" aria-hidden />}
                    {info.label}
                  </span>
                  <Badge tone={v.live ? "ok" : "neutral"}>{v.live ? "Live" : "Mock"}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted">
                  {v.live ? info.live : info.mock}
                  {v.detail && !v.live ? "" : v.detail ? ` (${v.detail})` : ""}
                  {k === "llm" && v.live && v.model ? ` Model: ${v.model}.` : ""}
                </p>
                {!v.live && info.hint && <p className="mt-1 text-xs text-muted">To enable: {info.hint}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">Keys come only from the server environment (.env); nothing is entered in the browser. Synthetic demonstration data only.</p>
      {jobs.data && (
        <details className="mt-3 rounded-lg border border-line p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Background jobs: {jobs.data.enabled ? `on, every ${jobs.data.tick_seconds} s` : "off (JOBS_ENABLED=false)"}
          </summary>
          <p className="mt-1 text-xs text-muted">Deterministic checks only; no AI runs on a timer except optional phrasing of the two daily briefings.</p>
          <ul className="mt-2 space-y-1 text-sm">
            {jobs.data.jobs.length === 0 && <li className="text-muted">No runs yet.</li>}
            {jobs.data.jobs.map((j) => (
              <li key={j.job} className="flex flex-wrap justify-between gap-2">
                <span>{JOB_LABELS[j.job] ?? j.job}</span>
                <span className={j.last_status === "error" ? "text-danger" : "text-muted"}>
                  {j.last_status} · {new Date(j.last_run_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
