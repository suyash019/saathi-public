// An Ask Saathi answer as labelled sections: the answer in one line, the family's notes that back it
// (quoted, each with a link to its page), what the notes don't cover, how the family asked to be
// reached, and how Saathi found it. Everything shown comes from the server's card; nothing is added here.
import { useState } from "react";
import { BookOpen, ChevronRight, Copy, FileText, MessageSquareText } from "lucide-react";
import { CitationLink, cx } from "../ui";
import Markdown from "./Markdown";
import type { AnswerCardData } from "./types";

/** `folded`: shown under "Why / sources", where the answer line and the draft message are already above. */
export default function AnswerCardSections({ card, folded = false }: { card: AnswerCardData; folded?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2.5">
      {!folded && <p className="text-[0.95rem] font-semibold leading-snug">{card.answer}</p>}

      {card.guidance && (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
          <BookOpen size={13} aria-hidden className="text-primary" />
          <span>General guidance from {card.guidance.source.publisher}, not a family rule.</span>
          <a href={card.guidance.source.url} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">
            {card.guidance.source.title}
          </a>
          {card.guidance.tips.length > 0 && <span className="w-full text-ink">{card.guidance.tips.join(" ")}</span>}
        </p>
      )}

      {card.evidence.length > 0 && (
        <section aria-label={card.evidence_label ?? (card.guidance ? "Worth knowing" : "From the family's notes")}>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{card.evidence_label ?? (card.guidance ? "Worth knowing" : "From the notes")}</h3>
          <ul className="space-y-1.5">
            {card.evidence.map((e, i) => (
              <li key={`${i}-${e.text.slice(0, 20)}`} className="rounded-lg border-l-2 border-primary/40 bg-primary-soft/30 py-1 pl-2.5 pr-2">
                <p className="text-sm">
                  {e.from ? <span className="font-medium">{e.from}, today: </span> : null}
                  {e.text}
                </p>
                {e.citation ? (
                  <CitationLink c={e.citation} />
                ) : e.source ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted">
                    <FileText size={12} aria-hidden /> {e.source}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {card.gaps.length > 0 && !card.guidance && (
        <section aria-label="Not in the notes">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Not in the notes</h3>
          <div className="flex flex-wrap gap-1.5">
            {card.gaps.map((g) => (
              <span key={g} className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs">
                {g}
              </span>
            ))}
          </div>
        </section>
      )}

      {card.more && (
        <div className="text-sm">
          <Markdown text={card.more} />
        </div>
      )}

      {card.ask && (
        <section aria-label="Ask the family" className="flex items-start gap-2 rounded-lg bg-surface py-1.5 text-sm">
          <MessageSquareText size={16} aria-hidden className="mt-0.5 shrink-0 text-primary" />
          <p>
            <span className="font-medium">Ask the family. </span>
            {card.ask.from ? `${card.ask.from}, today: ` : ""}“{card.ask.text}”{card.ask.source ? <span className="text-xs text-muted"> ({card.ask.source})</span> : null}
          </p>
        </section>
      )}

      {card.draft && !folded && <DraftText draft={card.draft} />}

      {card.method && (
        <div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="inline-flex items-center gap-1 rounded px-1 text-xs text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary"
          >
            <ChevronRight size={13} aria-hidden className={cx("transition-transform motion-reduce:transition-none", open && "rotate-90")} />
            How I found this
          </button>
          {open && <p className="mt-0.5 pl-5 text-xs text-muted">{card.method}</p>}
        </div>
      )}
    </div>
  );
}

/** A message the caregiver can copy and send themselves. Nothing is sent by Saathi. */
export function DraftText({ draft }: { draft: NonNullable<AnswerCardData["draft"]> }) {
  const [copied, setCopied] = useState(false);
  const first = draft.to.name.split(/\s+/)[0];
  const body = draft.text.replace(/https?:\/\/\S+/g, "").slice(0, 200);
  const copy = () => {
    navigator.clipboard?.writeText(body).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <section aria-label={`Check with ${first}`} className="rounded-lg border border-line bg-surface p-2.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Check with {first}</h3>
      <p className="mt-1 text-sm">“{body}”</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <Copy size={15} aria-hidden /> {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </section>
  );
}
