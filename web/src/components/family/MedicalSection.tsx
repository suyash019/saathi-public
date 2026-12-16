// Medical details and documents on a child's profile (only rendered with medical.read). Read-only here;
// changes and uploads happen on the existing pages, offered only with medical.write / documents.upload.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, FileText, Pill, Upload } from "lucide-react";
import { callTool, keys } from "../../lib/api";
import { has, type Child } from "../../lib/family";
import { Button, Card, Citations, ErrorNote, RecordStatusBadge, Spinner } from "../ui";
import type { Citation, RecordStatus } from "../../lib/api";

type Allergy = { id: string; substance: string; reaction: string | null; severity?: string | null; record_status: RecordStatus; citations?: Citation[] };
type Med = { id: string; name: string; strength?: string | null; dose?: string | null; frequency?: string | null; record_status: RecordStatus; citations?: Citation[] };
type Doc = { id: string; title?: string | null; original_filename?: string | null; filename?: string | null; category?: string | null; document_date?: string | null };

export default function MedicalSection({ child, go }: { child: Child; go: (path: string) => void }) {
  const pid = child.id;
  const allergies = useQuery({ queryKey: keys.patient(pid, "family", "allergies"), queryFn: () => callTool<{ allergies: Allergy[] }>(pid, "get_patient_allergies", {}) });
  const meds = useQuery({ queryKey: keys.patient(pid, "family", "medications"), queryFn: () => callTool<{ medications: Med[]; prn_medications: Med[] }>(pid, "get_active_medications", {}) });
  const docs = useQuery({ queryKey: keys.patient(pid, "family", "documents"), queryFn: () => callTool<{ documents: Doc[] }>(pid, "list_documents", {}) });
  const canEdit = has(child.me, "medical.write");
  const canUpload = has(child.me, "documents.upload");

  return (
    <div className="space-y-4">
      <Card title={<span className="inline-flex items-center gap-2"><AlertTriangle size={17} aria-hidden /> Allergies</span>}>
        {allergies.isLoading ? (
          <Spinner />
        ) : allergies.isError ? (
          <ErrorNote error={allergies.error} />
        ) : allergies.data?.allergies.length ? (
          <ul className="space-y-2">
            {allergies.data.allergies.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <strong className="text-danger">{a.substance}</strong>
                {a.reaction && <span className="text-sm text-muted">{a.reaction}</span>}
                {a.record_status !== "active" && <RecordStatusBadge status={a.record_status} />}
                <Citations items={a.citations} compact />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No allergies are recorded. That doesn't mean there are none; check with a parent.</p>
        )}
      </Card>

      <Card title={<span className="inline-flex items-center gap-2"><Pill size={17} aria-hidden /> Medicines</span>} actions={<Button size="sm" variant="secondary" onClick={() => go("/about")}>{canEdit ? "Open and edit" : "Details"}</Button>}>
        {meds.isLoading ? (
          <Spinner />
        ) : meds.isError ? (
          <ErrorNote error={meds.error} />
        ) : (meds.data?.medications.length ?? 0) + (meds.data?.prn_medications.length ?? 0) ? (
          <ul className="space-y-2">
            {[...(meds.data?.medications ?? []), ...(meds.data?.prn_medications ?? [])].map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{[m.name, m.strength].filter(Boolean).join(" ")}</span>
                {m.frequency && <span className="text-sm text-muted">{m.frequency}</span>}
                {m.record_status !== "active" && <RecordStatusBadge status={m.record_status} />}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No current medicines are recorded.</p>
        )}
      </Card>

      <Card
        title={<span className="inline-flex items-center gap-2"><FileText size={17} aria-hidden /> Documents</span>}
        actions={
          canUpload ? (
            <Button size="sm" onClick={() => go("/documents")}>
              <Upload size={15} aria-hidden /> Upload
            </Button>
          ) : undefined
        }
      >
        {docs.isLoading ? (
          <Spinner />
        ) : docs.isError ? (
          <ErrorNote error={docs.error} />
        ) : docs.data?.documents.length ? (
          <ul className="divide-y divide-line">
            {docs.data.documents.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => go(`/documents/${d.id}`)} className="flex min-h-11 w-full items-center justify-between gap-3 px-1 py-2 text-left hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="min-w-0 truncate">{d.title || d.original_filename || d.filename || "Document"}</span>
                  {d.document_date && <span className="shrink-0 text-sm text-muted">{d.document_date}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No documents yet.</p>
        )}
      </Card>
    </div>
  );
}
