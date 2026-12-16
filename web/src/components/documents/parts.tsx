// Shared pieces for the document screens: drop zone, status badges, snippet and quote highlighting.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CopyCheck, FileText, FileImage, File as FileIcon, Loader2, UploadCloud, X, XCircle } from "lucide-react";
import { Badge, cx } from "../ui";
import { ACCEPT, clientCheck, fmtBytes, type DocWarning } from "./types";

export type PendingFile = { key: string; file: File; problem: string | null };

/** Drag-and-drop (or browse) multi-file picker. Files are only validated here; nothing uploads yet. */
export function DropZone({ files, onChange, disabled }: { files: PendingFile[]; onChange: (f: PendingFile[]) => void; disabled?: boolean }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const add = (list: FileList | File[] | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (next.some((x) => x.file.name === f.name && x.file.size === f.size && x.file.lastModified === f.lastModified)) continue;
      next.push({ key: `${f.name}-${f.size}-${f.lastModified}-${Math.random()}`, file: f, problem: clientCheck(f) });
    }
    onChange(next);
  };
  return (
    <div>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-label="Add documents: drop files here or press Enter to browse"
        onClick={() => !disabled && input.current?.click()}
        onKeyDown={(e) => {
          if (!disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            input.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) add(e.dataTransfer.files);
        }}
        className={cx(
          "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-8 text-center transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
          over ? "border-primary bg-primary-soft" : "border-line bg-surface hover:bg-canvas",
          disabled && "cursor-not-allowed opacity-60",
        )}
      >
        <UploadCloud size={32} className="text-primary" aria-hidden />
        <p className="font-medium">Drop the whole stack here, or click to choose files</p>
        <p className="text-sm text-muted">PDFs (including scans), Word documents, photos of labels or pages, and text files. No need to sort them: the app classifies each one.</p>
        <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} onChange={(e) => (add(e.target.files), (e.target.value = ""))} />
      </div>
      {files.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-surface">
          {files.map((p) => (
            <li key={p.key} className="flex items-center gap-3 px-3 py-2 text-sm">
              <FileKindIcon name={p.file.name} />
              <span className="min-w-0 flex-1 truncate" title={p.file.name}>
                {p.file.name}
              </span>
              <span className="shrink-0 text-xs text-muted">{fmtBytes(p.file.size)}</span>
              {p.problem && (
                <span className="shrink-0 text-xs text-danger" role="note">
                  {p.problem}
                </span>
              )}
              {!disabled && (
                <button type="button" onClick={() => onChange(files.filter((x) => x.key !== p.key))} className="rounded p-1 text-muted hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-primary" aria-label={`Remove ${p.file.name}`}>
                  <X size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FileKindIcon({ name, mediaType }: { name?: string; mediaType?: string }) {
  const ext = (name ?? "").split(".").pop()?.toLowerCase();
  if (mediaType?.startsWith("image/") || ["png", "jpg", "jpeg", "webp"].includes(ext ?? "")) return <FileImage size={16} className="shrink-0 text-accent" aria-hidden />;
  if (mediaType === "application/pdf" || ext === "pdf" || ext === "docx" || ext === "txt") return <FileText size={16} className="shrink-0 text-primary" aria-hidden />;
  return <FileIcon size={16} className="shrink-0 text-muted" aria-hidden />;
}

export function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "processed":
      return (
        <Badge tone="ok">
          <CheckCircle2 size={12} aria-hidden /> Processed
        </Badge>
      );
    case "uploaded":
    case "processing":
      return (
        <Badge tone="primary">
          <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden /> {status === "uploaded" ? "Queued" : "Processing"}
        </Badge>
      );
    case "failed":
      return (
        <Badge tone="danger">
          <XCircle size={12} aria-hidden /> Failed
        </Badge>
      );
    case "duplicate":
      return (
        <Badge>
          <CopyCheck size={12} aria-hidden /> Already uploaded
        </Badge>
      );
    case "rejected":
      return (
        <Badge tone="danger">
          <XCircle size={12} aria-hidden /> Not accepted
        </Badge>
      );
    default:
      return <Badge>{status}</Badge>;
  }
}

export function WarningList({ warnings, compact }: { warnings: DocWarning[]; compact?: boolean }) {
  const shown = warnings.filter((w) => w.severity === "warning" || !compact);
  if (!shown.length) return null;
  return (
    <ul className="space-y-1">
      {shown.map((w, i) => (
        <li key={i} className={cx("flex items-start gap-1.5 text-xs", w.severity === "warning" ? "text-warn" : "text-muted")}>
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span>{w.message}</span>
        </li>
      ))}
    </ul>
  );
}

/** Full-text snippets come back with [[ ]] around the matched words. */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(/(\[\[.*?\]\])/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("[[") && p.endsWith("]]") ? (
          <mark key={i} className="rounded bg-warn-soft px-0.5 text-ink">
            {p.slice(2, -2)}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Find the quote in the page text, tolerating line breaks and punctuation differences. */
export function locateQuote(text: string, quote: string | null | undefined): [number, number] | null {
  if (!quote) return null;
  const words = quote.match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return null;
  const re = new RegExp(words.map(escapeRe).join("[^\\p{L}\\p{N}]+"), "iu");
  const m = re.exec(text);
  return m ? [m.index, m.index + m[0].length] : null;
}

/** Page text with the cited quote highlighted and scrolled into view. */
export function HighlightedText({ text, quote, empty }: { text: string; quote?: string | null; empty?: ReactNode }) {
  const range = useMemo(() => locateQuote(text, quote), [text, quote]);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    mark.current?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [range]);
  if (!text.trim()) return <>{empty}</>;
  return (
    <div className="whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed">
      {range ? (
        <>
          {text.slice(0, range[0])}
          <mark ref={mark} className="rounded bg-warn-soft px-0.5 text-ink ring-2 ring-warn/40">
            {text.slice(range[0], range[1])}
          </mark>
          {text.slice(range[1])}
        </>
      ) : (
        text
      )}
    </div>
  );
}
