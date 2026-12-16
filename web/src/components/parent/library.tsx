import { useQuery } from "@tanstack/react-query";
import { FileHeart, GraduationCap, NotebookPen } from "lucide-react";
import { api, keys } from "../../lib/api";
import { fmtDate, type DocumentItem } from "../documents/types";

export function useLibrary(pid: string, qs = "", enabled = true) {
  return useQuery({
    queryKey: keys.patient(pid, "documents", "list", qs),
    queryFn: () => api<{ documents: DocumentItem[]; onboarding_status: string }>(`/api/patients/${pid}/documents${qs ? `?${qs}` : ""}`),
    enabled,
    refetchInterval: q => q.state.data?.documents.some(d => ["uploaded", "processing"].includes(d.status)) ? 2000 : false,
  });
}

// Presentation hints only. These groups never grant access or decide what the assistant can use.
export const groups = ["School", "Healthcare", "Family"] as const;
export function group(d: DocumentItem) {
  const hint = [d.category, d.category_label, d.title, d.filename].join(" ");
  if (/school|classroom|teacher|education|\biep\b/i.test(hint)) return "School";
  if (/family|calendar|preferences|about.me|about[ _]my|caregiver|update.from/i.test(hint)) return "Family";
  return (d.category && d.category !== "other") || /medical|health|therapy|clinic|hospital|allerg|pharmacy/i.test(hint) ? "Healthcare" : "Family";
}
export const title = (d: DocumentItem) => d.title?.trim() || d.filename.replace(/_/g, " ");
export const date = (d: DocumentItem) => d.document_date || d.uploaded_at.slice(0, 10);
export const toggleId = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];

export function RecordLabel({ doc }: { doc: DocumentItem }) {
  const kind = group(doc);
  const Icon = kind === "School" ? GraduationCap : kind === "Healthcare" ? FileHeart : NotebookPen;
  return <>
    <span className={`pd-tile ${kind === "School" ? "blue" : kind === "Healthcare" ? "rose" : "mint"}`}><Icon size={19}/></span>
    <span className="cc-copy"><strong>{title(doc)}</strong>
      <small>{doc.author || doc.category_label || kind} · {doc.file_type.toUpperCase()}{doc.status !== "processed" && ` · ${doc.status}`}{doc.warnings.length > 0 && " · Check original"}</small>
    </span>
    <time dateTime={date(doc)}>{fmtDate(date(doc))}</time>
  </>;
}
