// Minimal, safe markdown renderer for assistant answers: builds React elements only (no HTML
// injection). Supports paragraphs, headings, lists, blockquotes, rules, simple tables, fenced code,
// **bold**, *italic*, `code` and links (http(s), tel:, mailto: and in-app paths).
import type { ReactNode } from "react";
import { Link } from "react-router";

const INLINE = /(\\[*_`[\]\\])|(\*\*[^*]+?\*\*)|(`[^`]+`)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*?\*)|(\b_[^_\s][^_]*?_\b)/g;

function safeHref(url: string): { href: string; internal: boolean } | null {
  if (url.startsWith("/") && !url.startsWith("//")) return { href: url, internal: true };
  if (/^(https?:|tel:|mailto:)/i.test(url)) return { href: url, internal: false };
  return null;
}

export function inline(text: string, keyBase = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const tok = m[0];
    const key = `${keyBase}-${k++}`;
    if (m[1]) out.push(tok.slice(1));
    else if (m[2]) out.push(<strong key={key}>{inline(tok.slice(2, -2), key)}</strong>);
    else if (m[3]) out.push(<code key={key} className="rounded bg-canvas px-1 py-0.5 text-[0.85em]">{tok.slice(1, -1)}</code>);
    else if (m[4]) {
      const lm = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const target = lm ? safeHref(lm[2]) : null;
      if (lm && target)
        out.push(
          target.internal ? (
            <Link key={key} to={target.href} className="rounded-sm text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
              {inline(lm[1], key)}
            </Link>
          ) : (
            <a key={key} href={target.href} className="rounded-sm text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" {...(/^https?:/i.test(target.href) ? { target: "_blank", rel: "noreferrer noopener" } : {})}>
              {inline(lm[1], key)}
            </a>
          ),
        );
      else out.push(lm ? lm[1] : tok);
    } else if (m[5] || m[6]) out.push(<em key={key}>{inline(tok.slice(1, -1), key)}</em>);
    last = idx + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block =
  | { t: "p"; text: string }
  | { t: "h"; level: number; text: string }
  | { t: "ul" | "ol"; items: string[] }
  | { t: "quote"; text: string }
  | { t: "hr" }
  | { t: "code"; text: string }
  | { t: "table"; head: string[]; rows: string[][] };

function parse(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^```/.test(line.trim())) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) buf.push(lines[i++]);
      i++;
      blocks.push({ t: "code", text: buf.join("\n") });
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      blocks.push({ t: "h", level: h[1].length, text: h[2] });
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push({ t: "table", head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push({ t: "quote", text: buf.join("\n") });
      continue;
    }
    if (/^\s*([-*•])\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/.test(lines[i]) : /^\s*([-*•])\s+/.test(lines[i]))) {
        items.push(lines[i].replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/, ""));
        i++;
        // continuation lines (indented) belong to the item
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items[items.length - 1] += ` ${lines[i++].trim()}`;
        while (i < lines.length && !lines[i].trim() && i + 1 < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/).test(lines[i + 1])) i++;
      }
      blocks.push({ t: ordered ? "ol" : "ul", items });
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4})\s|^\s*>|^\s*([-*•])\s+|^\s*\d+[.)]\s+|^```/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) buf.push(lines[i++]);
    blocks.push({ t: "p", text: buf.join("\n") });
  }
  return blocks;
}

function withBreaks(text: string, key: string): ReactNode[] {
  const parts = text.split("\n");
  return parts.flatMap((p, i) => (i < parts.length - 1 ? [...inline(p, `${key}-${i}`), <br key={`${key}-br-${i}`} />] : inline(p, `${key}-${i}`)));
}

export default function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = parse(text);
  return (
    <div className={className ?? "space-y-2 text-sm leading-relaxed"}>
      {blocks.map((b, i) => {
        const key = `b${i}`;
        switch (b.t) {
          case "h":
            return b.level <= 2 ? (
              <h3 key={key} className="text-base font-semibold">
                {inline(b.text, key)}
              </h3>
            ) : (
              <h4 key={key} className="font-semibold">
                {inline(b.text, key)}
              </h4>
            );
          case "ul":
          case "ol": {
            const Tag = b.t;
            return (
              <Tag key={key} className={b.t === "ul" ? "list-disc space-y-1 pl-5" : "list-decimal space-y-1 pl-5"}>
                {b.items.map((it, j) => (
                  <li key={`${key}-${j}`}>{inline(it, `${key}-${j}`)}</li>
                ))}
              </Tag>
            );
          }
          case "quote":
            return (
              <blockquote key={key} className="border-l-2 border-line pl-3 text-muted">
                {withBreaks(b.text, key)}
              </blockquote>
            );
          case "hr":
            return <hr key={key} className="border-line" />;
          case "code":
            return (
              <pre key={key} className="overflow-x-auto rounded-lg bg-canvas p-2 text-xs">
                {b.text}
              </pre>
            );
          case "table":
            return (
              <div key={key} className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr>
                      {b.head.map((h, j) => (
                        <th key={j} className="border-b border-line px-2 py-1 text-left font-semibold">
                          {inline(h, `${key}-h${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, x) => (
                          <td key={x} className="border-b border-line px-2 py-1 align-top">
                            {inline(c, `${key}-${j}-${x}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return <p key={key}>{withBreaks(b.text, key)}</p>;
        }
      })}
    </div>
  );
}

/** Plain text for speech: strips markdown syntax, links keep their label. */
export function toSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*#{1,4}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, "")
    .replace(/\|/g, ", ")
    .replace(/[*_`]/g, "")
    .replace(/^\s*-{3,}\s*$/gm, "")
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/([:.!?])\s*\./g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}
