// Caregiver log history with category filter and what each entry applied, flagged or proposed.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { CalendarClock, CheckCircle2, CircleDot, Flag, Mic, NotebookPen } from "lucide-react";
import { callTool, keys } from "../../lib/api";
import { Badge, Card, cx, EmptyState, ErrorNote, Spinner } from "../ui";
import { CATEGORY_LABELS, formatLocal, type LogCategory, type LogEntry, type LogExtraction } from "./types";

const ACTION_STYLE: Record<LogExtraction["action"], { tone: string; icon: typeof CheckCircle2; text: string }> = {
  created: { tone: "text-ok", icon: CheckCircle2, text: "Applied" },
  updated: { tone: "text-ok", icon: CheckCircle2, text: "Updated" },
  flagged: { tone: "text-warn", icon: Flag, text: "Flagged" },
  proposed: { tone: "text-primary", icon: CalendarClock, text: "Proposed" },
  none: { tone: "text-muted", icon: CircleDot, text: "Noted" },
};

export function ExtractionList({ items }: { items: LogExtraction[]; patientId?: string }) {
  const shown = items.filter((x) => x.label);
  if (!shown.length) return null;
  return (
    <ul className="mt-2 space-y-1">
      {shown.map((x) => {
        const s = ACTION_STYLE[x.action] ?? ACTION_STYLE.none;
        const Icon = s.icon;
        return (
          <li key={x.id} className="flex items-start gap-1.5 text-sm">
            <Icon size={14} className={cx("mt-0.5 shrink-0", s.tone)} aria-hidden />
            <span>
              <span className="sr-only">{s.text}: </span>
              {x.label}
              {x.target_table === "incident_reports" && x.target_id && (
                <>
                  {" "}
                  <a href={`#incident-${x.target_id}`} className="text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-primary">
                    Open report
                  </a>
                </>
              )}
              {x.target_table === "schedule_proposals" && (
                <>
                  {" "}
                  <Link to="/" className="text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-primary">
                    Review on the schedule
                  </Link>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const RANGES = [
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "all", label: "All", days: 365 },
] as const;

export default function LogList({ patientId }: { patientId: string }) {
  const [category, setCategory] = useState<LogCategory | "">("");
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30");
  const days = RANGES.find((r) => r.id === range)!.days;
  const q = useQuery({
    queryKey: keys.patient(patientId, "logs", { category, range }),
    queryFn: () => {
      const end = new Date();
      const start = new Date(end.getTime() - days * 86400000);
      const iso = (d: Date) => d.toLocaleDateString("en-CA");
      return callTool<{ logs: LogEntry[] }>(patientId, "retrieve_caregiver_logs", { start: iso(start), end: iso(new Date(end.getTime() + 86400000)), ...(category ? { category } : {}), limit: 100 });
    },
  });

  return (
    <Card
      title="Log entries"
      actions={
        <div className="flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="log-cat">
            Category
          </label>
          <select id="log-cat" value={category} onChange={(e) => setCategory(e.target.value as LogCategory | "")} className="rounded-lg border border-line bg-surface px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-primary">
            <option value="">All categories</option>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="log-range">
            Period
          </label>
          <select id="log-range" value={range} onChange={(e) => setRange(e.target.value as typeof range)} className="rounded-lg border border-line bg-surface px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-primary">
            {RANGES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
      }
    >
      {q.isLoading && <Spinner label="Loading entries" />}
      {q.error && <ErrorNote error={q.error} />}
      {q.data && !q.data.logs.length && (
        <EmptyState title="No entries yet">Entries you write or dictate appear here with what they changed.</EmptyState>
      )}
      <ol className="space-y-3">
        {q.data?.logs.map((l) => (
          <li key={l.id} id={`entry-${l.id}`} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>{formatLocal(l.local_datetime)}</span>
              {l.input_mode === "voice" ? (
                <span className="inline-flex items-center gap-1">
                  <Mic size={12} aria-hidden /> dictated
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <NotebookPen size={12} aria-hidden /> typed
                </span>
              )}
              {l.category && <Badge tone={l.category === "incident" ? "danger" : l.category === "health_observation" ? "warn" : "primary"}>{CATEGORY_LABELS[l.category]}</Badge>}
              {l.status === "needs_review" && <Badge tone="warn">Sent for review</Badge>}
              {l.status === "failed" && <Badge tone="danger">Review failed</Badge>}
              {l.classified_by === "rules" && <Badge>Keyword rules</Badge>}
            </div>
            <blockquote className="mt-1.5 whitespace-pre-wrap border-l-2 border-line pl-3 text-sm">{l.raw_text}</blockquote>
            <ExtractionList items={l.extractions} />
          </li>
        ))}
      </ol>
    </Card>
  );
}
