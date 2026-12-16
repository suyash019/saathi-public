// Building blocks for the patient overview: fact rows, tap-to-call links, discrepancy cards.
import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Phone, ShieldAlert } from "lucide-react";
import { callTool, keys, type Citation, type RecordStatus } from "../../lib/api";
import { Badge, Button, Citations, RecordStatusBadge, cx } from "../ui";
import type { Overview } from "./types";

/** One fact: label, optional detail, record status and compact citations. Disputed facts are marked, never hidden. */
export function FactRow({ title, detail, status, citations, extra }: { title: ReactNode; detail?: ReactNode; status: RecordStatus; citations?: Citation[]; extra?: ReactNode }) {
  return (
    <li className={cx("py-2", status === "conflict" && "rounded-lg bg-danger-soft/50 px-2")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium">{title}</span>
        <RecordStatusBadge status={status} />
        {extra}
      </div>
      {detail && <div className="mt-0.5 text-sm text-muted">{detail}</div>}
      <Sources items={citations} />
    </li>
  );
}

/** Up to two distinct sources (document + page), verified first, then "+N more". */
export function Sources({ items, max = 2 }: { items?: Citation[]; max?: number }) {
  if (!items?.length) return null;
  const seen = new Set<string>();
  const unique = items.filter((c) => {
    const k = `${c.document_id ?? c.citation_id}#${c.page ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const shown = unique.slice(0, max);
  return (
    <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs">
      <Citations items={shown} />
      {unique.length > max && (
        <span className="text-muted" title={unique.slice(max).map((c) => `${c.document_title || c.filename || "Caregiver log"}${c.page ? `, p. ${c.page}` : ""}`).join("\n")}>
          +{unique.length - max} more source{unique.length - max === 1 ? "" : "s"}
        </span>
      )}
    </div>
  );
}

export function FactList({ children, empty }: { children: ReactNode; empty: string }) {
  const arr = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  if (!arr.length) return <p className="text-sm text-muted">{empty}</p>;
  return <ul className="divide-y divide-line">{children}</ul>;
}

export const join = (...parts: (string | number | null | undefined | false)[]) => parts.filter((p) => p !== null && p !== undefined && p !== false && p !== "").join(" · ");

/** "Metformin 500 mg" without repeating a strength the name already contains. */
export function medLabel(name: string, strength: string | null) {
  if (!strength) return name;
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, "");
  return norm(name).includes(norm(strength)) ? name : `${name} ${strength}`;
}

/** tel: link with a large touch target. */
export function CallLink({ phone, label }: { phone: string; label?: string }) {
  const href = `tel:${phone.replace(/[^\d+]/g, "")}`;
  return (
    <a href={href} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-primary hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary">
      <Phone size={16} aria-hidden />
      {label ? `${label}: ` : ""}
      {phone}
    </a>
  );
}

export function formatAddress(a: Overview["patient"]["address"]) {
  if (!a) return null;
  if (typeof a === "string") return a;
  return [a.line1, a.line2, [a.city, a.state].filter(Boolean).join(", "), a.postal_code].filter(Boolean).join(", ") || null;
}

const SEVERITY_LABEL = { safety_critical: "Safety-critical", important: "Important", minor: "Minor" } as const;

export function DiscrepancyCard({ d, patientId }: { d: Overview["discrepancies"][number]; patientId: string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const qc = useQueryClient();
  const resolve = useMutation({
    mutationFn: (resolution: "resolved" | "dismissed") => callTool(patientId, "resolve_discrepancy", { discrepancy_id: d.id, resolution, note }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.patient(patientId) }),
  });
  const critical = d.severity === "safety_critical";
  return (
    <li className={cx("rounded-lg border p-3", critical ? "border-danger/40 bg-danger-soft/40" : "border-line bg-surface")}>
      <div className="flex flex-wrap items-center gap-2">
        {critical ? <ShieldAlert size={16} className="text-danger" aria-hidden /> : <AlertTriangle size={16} className="text-warn" aria-hidden />}
        <Badge tone={critical ? "danger" : "warn"}>{SEVERITY_LABEL[d.severity]}</Badge>
        <span className="text-xs text-muted">
          {d.entity_type.replace("_", " ")}
          {d.field ? `, ${d.field}` : ""}
        </span>
      </div>
      <p className="mt-1.5 text-sm font-medium">{d.description}</p>
      {d.values.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm">
          {d.values.map((v, i) => (
            <li key={i} className="flex flex-wrap items-baseline gap-x-2">
              <span>“{typeof v.value === "string" ? v.value : JSON.stringify(v.value)}”</span>
              {v.source && <span className="text-xs text-muted">{v.source}</span>}
              {v.citation && <Citations items={[v.citation]} />}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">Clarify with the prescriber, pharmacist or care manager. The app does not pick a value.</p>
      {!open ? (
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setOpen(true)}>
          Record a clarification
        </Button>
      ) : (
        <div className="mt-2 space-y-2">
          <label className="block text-xs font-medium" htmlFor={`note-${d.id}`}>
            Who confirmed what (for example “Confirmed 500 mg with Dr. Adams’s office, 12/2”)
          </label>
          <textarea id={`note-${d.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="w-full rounded-lg border border-line bg-surface p-2 text-sm" />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={note.trim().length < 5 || resolve.isPending} onClick={() => resolve.mutate("resolved")}>
              Mark clarified
            </Button>
            <Button size="sm" variant="secondary" disabled={note.trim().length < 5 || resolve.isPending} onClick={() => resolve.mutate("dismissed")}>
              Not a real discrepancy
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
          {resolve.isError && <p className="text-xs text-danger">{resolve.error instanceof Error ? resolve.error.message : "Could not save"}</p>}
        </div>
      )}
    </li>
  );
}
