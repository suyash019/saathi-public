import { isSampleClock } from "./schedule/helpers";
// Small shared UI kit. Use these so every screen looks and behaves consistently.
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link } from "react-router";
import { AlertTriangle, FileText, Loader2, ShieldAlert } from "lucide-react";
import type { Citation, RecordStatus } from "../lib/api";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Button({ variant = "primary", size = "md", className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" }) {
  return (
    <button
      {...p}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50",
        // 40/44 px tall: comfortable for older hands and touch screens.
        size === "sm" ? "min-h-10 px-3 py-1.5 text-sm" : "min-h-11 px-3.5 py-2 text-sm",
        variant === "primary" && "bg-primary text-white hover:bg-primary-strong",
        variant === "secondary" && "border border-line bg-surface text-ink hover:bg-primary-soft",
        variant === "ghost" && "text-ink hover:bg-primary-soft",
        variant === "danger" && "bg-danger text-white hover:opacity-90",
        className,
      )}
    />
  );
}

export function Card({ title, actions, children, className, id }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cx("scroll-mt-4 rounded-xl border border-line bg-surface p-4 shadow-sm", className)}>
      {(title || actions) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-base font-semibold">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "warn" | "danger" | "primary" | "accent"; children: ReactNode }) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        tone === "neutral" && "bg-canvas text-muted ring-1 ring-line",
        tone === "ok" && "bg-ok-soft text-ok",
        tone === "warn" && "bg-warn-soft text-warn",
        tone === "danger" && "bg-danger-soft text-danger",
        tone === "primary" && "bg-primary-soft text-primary",
        tone === "accent" && "bg-accent-soft text-accent",
      )}
    >
      {children}
    </span>
  );
}

/** Shows record_status for clinical facts. Conflicts are never shown as normal facts. */
export function RecordStatusBadge({ status }: { status: RecordStatus }) {
  if (status === "active") return null;
  if (status === "conflict")
    return (
      <Badge tone="danger">
        <ShieldAlert size={12} /> Conflicting sources
      </Badge>
    );
  if (status === "needs_review") return <Badge tone="warn">Source not verified</Badge>;
  return <Badge>{status}</Badge>;
}

/** Link to the original document page. Every patient-specific fact should render its citations. */
export function CitationLink({ c, compact = false }: { c: Citation; compact?: boolean }) {
  const label = c.filename ? `${c.document_title || c.filename}${c.page ? `, p. ${c.page}` : ""}` : c.source || "Caregiver log";
  const body = (
    <span className={cx("inline-flex items-center gap-1 text-xs", c.verified ? "text-primary" : "text-warn")} title={`"${c.quote}"${c.verified ? "" : " (quote not verified on page)"}`}>
      <FileText size={12} />
      {compact ? (c.page ? `p. ${c.page}` : "source") : label}
    </span>
  );
  return c.url ? (
    <Link to={c.url} className="hover:underline">
      {body}
    </Link>
  ) : (
    body
  );
}

export function Citations({ items, compact }: { items?: Citation[]; compact?: boolean }) {
  if (!items?.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-x-2 gap-y-0.5">
      {items.map((c) => (
        <CitationLink key={c.citation_id} c={c} compact={compact} />
      ))}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted">
      <Loader2 size={16} className="motion-safe:animate-spin" />
      {label}
    </span>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line bg-surface/60 p-8 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-sm text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  const msg = error instanceof Error ? error.message : "Unavailable, please check.";
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg bg-danger-soft p-3 text-sm text-danger">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <span>{msg}</span>
    </div>
  );
}

/** Marks the account's private copy of the demo child (made with "Use synthetic data"), so it is never taken for real records. */
export function SyntheticTag({ className }: { className?: string }) {
  return (
    <span
      title="Synthetic demo data: a fictional child you can remove in Settings"
      className={cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-plum/10 px-2 py-0.5 text-xs font-semibold text-plum ring-1 ring-plum/20", className)}
    >
      Synthetic demo
    </span>
  );
}

export function SyntheticBanner() {
  const sample = isSampleClock();
  return (
    <div className="bg-canvas px-4 py-1 text-center text-xs text-muted">
      Fictional records{sample && " · Simulated time"} · Not for clinical use
    </div>
  );
}
