// Local text extraction: PDF (per page, with unpdf), DOCX (mammoth), plain text. Images have no
// local text. Pages with little or no extractable text are flagged `needs_ocr` (scanned pages).
import path from "node:path";

export const MEDIA_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  txt: "text/plain",
  eml: "message/rfc822",
};
export const ALLOWED_MEDIA_TYPES = new Set(Object.values(MEDIA_TYPES));
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Short human label for a media type ("PDF", "Word", "Image", "Text"). */
export function fileTypeLabel(mediaType) {
  if (mediaType === MEDIA_TYPES.pdf) return "PDF";
  if (mediaType === MEDIA_TYPES.docx) return "Word";
  if (mediaType?.startsWith("image/")) return "Image";
  if (mediaType === MEDIA_TYPES.txt) return "Text";
  if (mediaType === MEDIA_TYPES.eml) return "Email";
  return "File";
}

/** Media type from the file's magic bytes (falls back to extension for text). null = not allowed. */
export function detectMediaType(buffer, filename = "") {
  const ext = path.extname(filename).slice(1).toLowerCase();
  const b = buffer;
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return MEDIA_TYPES.pdf;
  if (b.length >= 8 && b[0] === 0x89 && b.subarray(1, 4).toString("latin1") === "PNG") return MEDIA_TYPES.png;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return MEDIA_TYPES.jpg;
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    // A zip container: accept only Word documents (word/document.xml must be present). Other archives are refused.
    return b.includes(Buffer.from("word/document.xml")) ? MEDIA_TYPES.docx : null;
  }
  if (["txt", "text", "eml", ""].includes(ext)) {
    if (b.includes(0)) return null; // binary
    const s = b.toString("utf8");
    if (s.includes("�")) return null; // not valid UTF-8
    // Markup is never accepted as text, whatever the file is called: HTML, SVG, XML, scripts.
    if (/^\s*(?:<!doctype|<html|<svg|<\?xml|<script|<body|<head|<iframe)/i.test(s) || /<script[\s>]/i.test(s)) return null;
    if (ext === "eml") return /^(?:from|to|subject|date|received|mime-version|message-id):/im.test(s) ? MEDIA_TYPES.eml : null;
    return MEDIA_TYPES.txt;
  }
  return null;
}

const MIN_PAGE_CHARS = 10; // fewer alphanumeric characters than this = treat the page as scanned

const alnumCount = (s) => (String(s).match(/[\p{L}\p{N}]/gu) || []).length;

/**
 * Extract text per page.
 * @returns {Promise<{ kind:'pdf'|'docx'|'image'|'text', pageCount:number,
 *   pages: {page_number:number, text:string, text_source:string, needs_ocr:boolean}[] }>}
 */
export async function extractPages({ buffer, mediaType }) {
  if (mediaType === MEDIA_TYPES.pdf) return extractPdf(buffer);
  if (mediaType === MEDIA_TYPES.docx) return extractDocx(buffer);
  if (mediaType?.startsWith("image/")) {
    return { kind: "image", pageCount: 1, pages: [{ page_number: 1, text: "", text_source: "none", needs_ocr: true }] };
  }
  if (mediaType === MEDIA_TYPES.txt || mediaType === MEDIA_TYPES.eml) return extractPlain(buffer);
  throw new Error(`Unsupported file type ${mediaType}`);
}

async function extractPdf(buffer) {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer)); // copy: pdf.js may detach the buffer
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const pages = [];
    for (let i = 0; i < totalPages; i++) {
      const t = cleanText(text[i] ?? "");
      const scanned = alnumCount(t) < MIN_PAGE_CHARS;
      pages.push({ page_number: i + 1, text: scanned ? "" : t, text_source: scanned ? "none" : "pdf_text", needs_ocr: scanned });
    }
    return { kind: "pdf", pageCount: totalPages, pages };
  } finally {
    await pdf.destroy?.().catch?.(() => {});
  }
}

async function extractDocx(buffer) {
  const mammoth = (await import("mammoth")).default;
  let model = null;
  // Capture mammoth's document model so explicit page breaks survive (extractRawText drops them).
  await mammoth.convertToHtml({ buffer }, { transformDocument: (doc) => ((model = doc), doc) });
  let text;
  if (model) text = docxElementText(model);
  else text = (await mammoth.extractRawText({ buffer })).value;
  const parts = text.split("\f").map(cleanText);
  // Drop empty trailing pages produced by a final page break.
  while (parts.length > 1 && !parts[parts.length - 1].trim()) parts.pop();
  return { kind: "docx", pageCount: parts.length, pages: parts.map((t, i) => ({ page_number: i + 1, text: t, text_source: "docx", needs_ocr: false })) };
}

function docxElementText(el) {
  switch (el.type) {
    case "text":
      return el.value;
    case "tab":
      return "\t";
    case "break":
      return el.breakType === "page" ? "\f" : "\n";
    case "paragraph":
      return (el.children || []).map(docxElementText).join("") + "\n";
    case "table":
      return (el.children || []).map(docxElementText).join("") + "\n";
    case "tableRow":
      return (el.children || []).map(docxElementText).join("\t").replace(/\n\t/g, "\t") + "\n";
    case "tableCell":
      return (el.children || []).map(docxElementText).join("").replace(/\n+$/, "");
    default:
      return (el.children || []).map(docxElementText).join("");
  }
}

function extractPlain(buffer) {
  const s = buffer.toString("utf8").replace(/^﻿/, "");
  const parts = s.split("\f").map(cleanText);
  while (parts.length > 1 && !parts[parts.length - 1].trim()) parts.pop();
  return { kind: "text", pageCount: parts.length, pages: parts.map((t, i) => ({ page_number: i + 1, text: t, text_source: "plain", needs_ocr: false })) };
}

function cleanText(s) {
  return String(s)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
