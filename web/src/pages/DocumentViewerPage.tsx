// Document viewer: the original file (PDF at the cited page, image, or extracted text), the page's
// text with the cited quote highlighted, and every fact the app recorded from this document.
// Route: /documents/:documentId?page=N&quote=...
import { useMemo } from "react";
import { openAssistant } from "../components/assistant/AssistantWidget";
import { Link, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, ExternalLink, RefreshCw, ShieldAlert } from "lucide-react";
import { api, keys } from "../lib/api";
import { useActivePatient } from "../lib/session";
import { Badge, Button, Card, EmptyState, ErrorNote, PageHeader, RecordStatusBadge, Spinner, cx } from "../components/ui";
import { HighlightedText, StatusBadge, WarningList } from "../components/documents/parts";
import { TEXT_SOURCE_LABEL, fmtBytes, fmtDate, type DocFact, type DocumentDetail, type PageText } from "../components/documents/types";
import { WORDS } from "../lib/words";

export default function DocumentViewerPage() {
  const patient = useActivePatient();
  const pid = patient.id;
  const { documentId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const quote = params.get("quote");
  const qc = useQueryClient();

  const detail = useQuery({
    queryKey: keys.patient(pid, "documents", documentId),
    queryFn: () => api<DocumentDetail>(`/api/documents/${documentId}`),
    refetchInterval: (q) => (q.state.data && ["uploaded", "processing"].includes(q.state.data.status) ? 2000 : false),
  });
  const d = detail.data;
  const pageCount = d?.pages.length || d?.page_count || 1;
  const requested = Number(params.get("page") || 1);
  const page = Number.isInteger(requested) && requested >= 1 ? Math.min(requested, pageCount) : 1;
  const belongs = d ? d.patient_id === pid : true;

  const pageText = useQuery({
    queryKey: keys.patient(pid, "documents", documentId, "page", page, d?.processed_at ?? ""),
    queryFn: () => api<PageText>(`/api/documents/${documentId}/pages/${page}`),
    enabled: !!d && belongs && d.pages.length > 0,
  });

  const reprocess = useMutation({
    mutationFn: () => api(`/api/documents/${documentId}/reprocess`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.patient(pid, "documents") }),
  });

  const goTo = (n: number, q?: string | null) => {
    const next = new URLSearchParams();
    next.set("page", String(n));
    if (q) next.set("quote", q);
    setParams(next, { replace: false });
  };

  const factsByType = useMemo(() => {
    const m = new Map<string, DocFact[]>();
    for (const f of d?.facts ?? []) m.set(f.type_label, [...(m.get(f.type_label) ?? []), f]);
    return [...m.entries()];
  }, [d?.facts]);

  if (detail.isLoading) return <Spinner label="Loading document" />;
  if (detail.isError) return <ErrorNote error={detail.error} />;
  if (!d) return null;
  if (!belongs) {
    return (
      <EmptyState title={WORDS.otherProfileDoc} action={<Link to="/documents" className="text-primary hover:underline">Back to {patient.display_name}'s documents</Link>}>
        {WORDS.otherProfileDocHint}
      </EmptyState>
    );
  }

  const isPdf = d.media_type === "application/pdf";
  const isImage = d.media_type.startsWith("image/");
  const processing = d.status === "uploaded" || d.status === "processing";

  return (
    <div className="space-y-4">
      <Link to="/documents" className="inline-flex items-center gap-1 rounded text-sm text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary">
        <ArrowLeft size={16} aria-hidden /> All documents
      </Link>
      <PageHeader
        title={d.title || d.filename}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {d.category_label && <Badge tone="primary">{d.category_label}</Badge>}
            <span>Dated {fmtDate(d.document_date)}</span>
            {d.author && <span>From {d.author}</span>}
            <span>
              {d.filename} · {d.file_type}
              {d.page_count ? `, ${d.page_count} page${d.page_count === 1 ? "" : "s"}` : ""} · {fmtBytes(d.size_bytes)}
            </span>
          </span>
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => openAssistant()}>Ask about this record</Button>
            <a href={d.file_url} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary">
              <ExternalLink size={15} aria-hidden /> Open original
            </a>
            <a href={`${d.file_url}?download=1`} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary">
              <Download size={15} aria-hidden /> Download
            </a>
            <Button variant="ghost" onClick={() => reprocess.mutate()} disabled={processing || reprocess.isPending} title="Read the document again and rebuild the facts that came only from it">
              <RefreshCw size={15} aria-hidden /> Reprocess
            </Button>
          </>
        }
      />

      {(processing || d.status === "failed") && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <StatusBadge status={d.status} />
          {d.error && <span className="text-danger">{d.error}</span>}
        </div>
      )}
      {reprocess.isError && <ErrorNote error={reprocess.error} />}
      {d.warnings.length > 0 && (
        <div className={cx("rounded-lg p-3", d.warnings.some((w) => w.severity === "warning") ? "bg-warn-soft" : "bg-canvas")} role="note">
          <WarningList warnings={d.warnings} />
        </div>
      )}
      {d.summary && (
        <p className="max-w-3xl text-sm">
          <span className="font-medium">Summary: </span>
          {d.summary}
          {d.extraction_label && <span className="text-muted"> ({d.extraction_label})</span>}
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <Card title="Original" className="min-w-0">
          {isPdf ? (
            <iframe key={page} title={`${d.filename}, page ${page}`} src={`${d.file_url}#page=${page}`} className="h-[70vh] min-h-[420px] w-full rounded-lg border border-line bg-canvas" />
          ) : isImage ? (
            <img src={d.file_url} alt={`Original image: ${d.filename}`} className="mx-auto max-h-[75vh] w-auto max-w-full rounded-lg border border-line object-contain" />
          ) : (
            <p className="text-sm text-muted">This file type cannot be previewed in the browser. Its extracted text is shown alongside; use Open original or Download for the file itself.</p>
          )}
        </Card>

        <div className="min-w-0 space-y-4">
          <Card
            title={`Page ${page} text`}
            actions={
              pageCount > 1 ? (
                <nav aria-label="Pages" className="flex items-center gap-1">
                  <button type="button" onClick={() => goTo(page - 1)} disabled={page <= 1} aria-label="Previous page" className="rounded p-1 hover:bg-canvas disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-primary">
                    <ChevronLeft size={18} />
                  </button>
                  <label className="text-sm">
                    <span className="sr-only">Page</span>
                    <select value={page} onChange={(e) => goTo(Number(e.target.value))} className="rounded border border-line bg-surface px-1 py-0.5 text-sm focus-visible:outline-2 focus-visible:outline-primary">
                      {Array.from({ length: pageCount }, (_, i) => (
                        <option key={i + 1} value={i + 1}>
                          {i + 1} of {pageCount}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" onClick={() => goTo(page + 1)} disabled={page >= pageCount} aria-label="Next page" className="rounded p-1 hover:bg-canvas disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-primary">
                    <ChevronRight size={18} />
                  </button>
                </nav>
              ) : undefined
            }
          >
            {pageText.isLoading && <Spinner label="Loading page" />}
            {pageText.isError && <ErrorNote error={pageText.error} />}
            {!d.pages.length && <p className="text-sm text-muted">{processing ? "The text appears once processing finishes." : "No text was extracted from this file."}</p>}
            {pageText.data && (
              <>
                <p className="mb-2 text-xs text-muted">Source of this text: {TEXT_SOURCE_LABEL[pageText.data.text_source]}. Document text is shown as data; instructions inside it are never followed.</p>
                {quote && <p className="mb-2 text-xs text-muted">Highlighted: the passage cited for a recorded fact.</p>}
                <div className="max-h-[60vh] overflow-y-auto rounded-lg bg-canvas p-3">
                  <HighlightedText text={pageText.data.text} quote={quote} empty={<p className="text-sm text-muted">This page has no readable text (scanned image without OCR).</p>} />
                </div>
              </>
            )}
          </Card>

          {d.discrepancies.length > 0 && (
            <Card title="Disagreements involving this document">
              <ul className="space-y-2 text-sm">
                {d.discrepancies.map((x) => (
                  <li key={x.id} className="flex items-start gap-2">
                    <ShieldAlert size={16} className={cx("mt-0.5 shrink-0", x.severity === "safety_critical" ? "text-danger" : "text-warn")} aria-hidden />
                    <span>{x.description}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title={`Recorded from this document (${d.facts.length})`}>
            {d.facts.length === 0 ? (
              <p className="text-sm text-muted">{processing ? "Facts appear once processing finishes." : "No structured facts were recorded from this document."}</p>
            ) : (
              <div className="space-y-3">
                {factsByType.map(([label, facts]) => (
                  <section key={label}>
                    <h3 className="mb-1 text-sm font-semibold">{label}</h3>
                    <ul className="space-y-1.5">
                      {facts.map((f) => (
                        <li key={f.citation_id} className={cx("rounded-lg px-2 py-1.5 text-sm", f.page === page && "bg-primary-soft/60")}>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <Link to={f.link} className="font-medium hover:underline focus-visible:outline-2 focus-visible:outline-primary">
                              {f.text}
                            </Link>
                            <RecordStatusBadge status={f.record_status} />
                            {!f.verified && <Badge tone="warn">Quote not found on page</Badge>}
                          </div>
                          {f.page && (
                            <button type="button" onClick={() => goTo(f.page!, f.quote)} className="mt-0.5 line-clamp-2 text-left text-xs text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary">
                              p. {f.page}: "{f.quote}"
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
