"""docgen - shared toolkit for the SYNTHETIC demonstration document packet.

Every document produced with this toolkit is a fictional demonstration record.
Every page must visibly carry the text banner ``BANNER_TEXT``; the builders in
this module add it automatically (header or footer) and ``verify_manifest``
checks it.

Quick map of the API (details in each docstring and in tools/docgen/README.md)

Paths and data
    REPO, DOCGEN_DIR, PACKET_DIR, MANIFEST_DIR, CANONICAL, OFFICIAL_FORMS_DIR,
    GENERATORS_DIR, SCRATCH_DIR, BANNER_TEXT
    load_canonical(path=CANONICAL) -> dict
    canonical_fact_ids(canonical) -> set[str]
    packet_path(filename, packet_dir=None) -> Path
    fmt_date("2026-11-15", "us"|"long"|"short"|"iso"|"dmy"|<strftime>) -> str

Fonts
    font(name, fallback="Helvetica") -> str          # "Handwriting", "Script", "Print", "Arial", ...
    font_family(name) -> str                          # registers bold/italic family for <b>/<i>
    register_ttf(name, path) -> str
    handwriting_image(text, font="Script", px=56, color=(20, 40, 140), rotation=-1.5) -> PIL.Image

Reportlab document builder (flowing documents with letterhead, banner, Page X of Y)
    Letterhead(org, address_lines=(), phone=None, fax=None, email=None, website=None,
               department=None, tagline=None, logo="cross", color="#1F4E79",
               accent="#6FA8DC", style="classic")
    DocBuilder(out_path, title=..., author=..., document_date="YYYY-MM-DD",
               letterhead=Letterhead|None, running_header=None, footer_left=None,
               banner_position="footer", watermark=False, ...)
        .title_block(title, subtitle=None, meta=None)
        .heading(text, level=1)
        .paragraph(text, style="body", markup="auto", **overrides)
        .bullets(items, style="body")
        .label_values(pairs, columns=2, style="inline"|"stacked"|"plain")
        .table(rows, header=None, col_widths=None, ...)
        .checkboxes(options, prompt=None, layout="inline")
        .signature(entries, columns=2)
        .note(text, title=None, tone="info"|"warning")
        .barcode(value, kind="Code128")
        .spacer(h), .hr(), .page_break(), .cond_page_break(h), .keep_together()
        .add(*flowables)
        .build() -> page count
    Canvas helpers for free-form layouts: open_canvas(...), draw_banner, draw_watermark,
    draw_logo, draw_letterhead, draw_checkbox, draw_wrapped, draw_signature_line,
    render_label(draw_fn, width_in, height_in) -> (PIL.Image, text)

Official forms
    form_fields(blank_pdf) -> list[dict]
    form_words(pdf, page=1) -> list[dict]       # printed words with PDF coordinates
    find_text(pdf, needle, page=1) -> list[dict]
    overlay_on_official_form(blank_pdf_path, page_overlays, out_path, ...) -> int

Scans and photos
    scanify(in_pdf, out_pdf, seed, dpi=150, style="scan"|"fax"|"photocopy") -> list[str]
    photo_from_images(images, out_path, seed, ...) -> Path
    render_page_image(pdf, page=1, dpi=110) -> PIL.Image
    preview_png(pdf, out_png=None, page=1, dpi=80) -> Path

Text, manifests and verification
    extract_page_texts(pdf_path) -> list[str]
    normalize(text) -> str
    locate_quote(page_texts, quote) -> list[int]
    fact(fact_id, entity, quote, page=None, **fields) -> dict
    make_manifest(doc_id, path=..., title=..., category=..., document_date=..., author=..., facts=...)
    write_manifest(doc_id, data, manifest_dir=None) -> Path
    verify_manifest(doc_id_or_path, packet_dir=None, canonical=None) -> list[str]
    verify_manifest_detailed(...) -> (problems, warnings)
    finalize(doc_id, path=..., ...) -> (manifest_path, problems)

All generated documents are SYNTHETIC. Patient facts must come from the canonical
profile (tools/docgen/canonical/maya.json); this module never invents any.
"""

from __future__ import annotations

import contextlib
import datetime as _dt
import io
import json
import math
import os
import re
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence
from xml.sax.saxutils import escape as _xml_escape

import numpy as np
import pdfplumber
import pypdfium2 as pdfium
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pypdf import PdfReader, PdfWriter, Transformation
from pypdf.generic import (
    ContentStream,
    DictionaryObject,
    NameObject,
    RectangleObject,
    StreamObject,
)
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4, LEGAL, LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import (
    BaseDocTemplate,
    CondPageBreak,
    Flowable,
    Frame,
    KeepTogether,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)
from reportlab.platypus.flowables import HRFlowable
from reportlab.lib.utils import simpleSplit

# --------------------------------------------------------------------------------------
# Paths and constants
# --------------------------------------------------------------------------------------

LIB_DIR = Path(__file__).resolve().parent
DOCGEN_DIR = LIB_DIR.parent
REPO = DOCGEN_DIR.parent.parent
FIXTURES_DIR = REPO / "fixtures" / "maya"
PACKET_DIR = FIXTURES_DIR / "packet"
MANIFEST_DIR = FIXTURES_DIR / "manifest"
CANONICAL = DOCGEN_DIR / "canonical" / "maya.json"
GENERATORS_DIR = DOCGEN_DIR / "generators"
OFFICIAL_FORMS_DIR = DOCGEN_DIR / "official_forms"
SCRATCH_DIR = DOCGEN_DIR / "_scratch"

#: Mandatory text banner. Must appear (as extractable text, or in the transcription for
#: scans/photos) on every page of every document.
BANNER_TEXT = "SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use"

PAGE_SIZES = {"letter": LETTER, "legal": LEGAL, "a4": A4}

MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}

MANIFEST_KEYS = (
    "document_id", "filename", "title", "category", "document_date", "author",
    "media_type", "scanned", "pages", "official_form", "facts", "page_text",
)

#: Quotes longer than this (after normalization) are reported: quotes must stay on one or
#: two printed lines.
MAX_QUOTE_CHARS = 240

#: Text-extraction settings shared by extraction and verification. Do not change them
#: per document: manifests store text produced with exactly these settings.
EXTRACT_KW = {"x_tolerance": 3, "y_tolerance": 3}

INK_BLUE = (0.10, 0.17, 0.55)
BANNER_RED = colors.HexColor("#9B1C1C")


# --------------------------------------------------------------------------------------
# Small utilities
# --------------------------------------------------------------------------------------

def load_canonical(path: str | os.PathLike = CANONICAL) -> dict:
    """Load the canonical patient profile JSON (the only source of patient facts)."""
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def canonical_fact_ids(canonical: Any) -> set[str]:
    """Collect every string value stored under a ``"fact_id"`` key anywhere in the JSON."""
    found: set[str] = set()

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "fact_id" and isinstance(v, str):
                    found.add(v)
                else:
                    walk(v)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(canonical)
    return found


def packet_path(filename: str, packet_dir: str | os.PathLike | None = None) -> Path:
    """Return the output path for a packet file, creating the directory if needed."""
    d = Path(packet_dir) if packet_dir else PACKET_DIR
    d.mkdir(parents=True, exist_ok=True)
    return d / filename


def manifest_path(doc_id: str, manifest_dir: str | os.PathLike | None = None) -> Path:
    d = Path(manifest_dir) if manifest_dir else MANIFEST_DIR
    return d / f"{doc_id}.json"


def esc(text: Any) -> str:
    """Escape text for reportlab Paragraph markup (&, <, >)."""
    return _xml_escape("" if text is None else str(text))


_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
           "September", "October", "November", "December"]


def fmt_date(iso: str, style: str = "us") -> str:
    """Format a YYYY-MM-DD date.

    styles: "us" 11/15/2026, "us_short" 11/15/26, "long" November 15, 2026,
    "short" Nov 15, 2026, "dmy" 15-Nov-2026, "iso" 2026-11-15; anything containing "%"
    is used as a strftime pattern.
    """
    d = _dt.date.fromisoformat(iso)
    if style == "us":
        return f"{d.month:02d}/{d.day:02d}/{d.year:04d}"
    if style == "us_short":
        return f"{d.month:02d}/{d.day:02d}/{d.year % 100:02d}"
    if style == "long":
        return f"{_MONTHS[d.month - 1]} {d.day}, {d.year}"
    if style == "short":
        return f"{_MONTHS[d.month - 1][:3]} {d.day}, {d.year}"
    if style == "dmy":
        return f"{d.day:02d}-{_MONTHS[d.month - 1][:3]}-{d.year}"
    if style == "iso":
        return d.isoformat()
    if "%" in style:
        return d.strftime(style)
    raise ValueError(f"unknown date style {style!r}")


def to_color(value: Any, default: Any = colors.black) -> colors.Color:
    """Accept '#RRGGBB', a reportlab Color, (r,g,b) in 0-1 or 0-255, or a colour name."""
    if value is None:
        return default
    if isinstance(value, colors.Color):
        return value
    if isinstance(value, str):
        if value.startswith("#"):
            return colors.HexColor(value)
        c = getattr(colors, value, None)
        if isinstance(c, colors.Color):
            return c
        raise ValueError(f"unknown colour {value!r}")
    if isinstance(value, (tuple, list)) and len(value) in (3, 4):
        vals = [float(v) for v in value[:3]]
        if max(vals) > 1.0:
            vals = [v / 255.0 for v in vals]
        return colors.Color(*vals)
    raise ValueError(f"unknown colour {value!r}")


def _tint(color: Any, amount: float) -> colors.Color:
    """Mix a colour with white; amount=0 keeps it, 1 gives white."""
    c = to_color(color)
    return colors.Color(c.red + (1 - c.red) * amount, c.green + (1 - c.green) * amount,
                        c.blue + (1 - c.blue) * amount)


def _rgb255(color: Any) -> tuple[int, int, int]:
    c = to_color(color)
    return (int(round(c.red * 255)), int(round(c.green * 255)), int(round(c.blue * 255)))


def _pdf_date_formatter(document_date: str | None, hour: int = 9, minute: int = 30):
    """reportlab date formatter that stamps CreationDate/ModDate with the document date."""
    if not document_date:
        return None
    d = _dt.date.fromisoformat(document_date)
    stamp = f"D:{d.year:04d}{d.month:02d}{d.day:02d}{hour:02d}{minute:02d}00-05'00'"
    return lambda *_args: stamp


def _pdf_date_string(document_date: str | None) -> str | None:
    f = _pdf_date_formatter(document_date)
    return f() if f else None


# --------------------------------------------------------------------------------------
# Fonts
# --------------------------------------------------------------------------------------

_FONT_DIRS = [
    Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts",
    Path.home() / "AppData" / "Local" / "Microsoft" / "Windows" / "Fonts",
    Path("/Library/Fonts"),
    Path("/System/Library/Fonts/Supplemental"),
    Path("/usr/share/fonts/truetype/msttcorefonts"),
    Path("/usr/share/fonts/truetype"),
]

#: Logical font name -> candidate TTF file names (first found wins).
FONT_CANDIDATES: dict[str, list[str]] = {
    "Handwriting": ["Inkfree.ttf"],          # casual handwriting (Ink Free)
    "Script": ["segoesc.ttf"],               # Segoe Script (signature-like)
    "Script-Bold": ["segoescb.ttf"],
    "Print": ["segoepr.ttf"],                # Segoe Print (printed handwriting)
    "Print-Bold": ["segoeprb.ttf"],
    "Arial": ["arial.ttf", "Arial.ttf"],
    "Arial-Bold": ["arialbd.ttf", "Arial Bold.ttf"],
    "Arial-Italic": ["ariali.ttf", "Arial Italic.ttf"],
    "Arial-BoldItalic": ["arialbi.ttf", "Arial Bold Italic.ttf"],
    "ArialNarrow": ["ARIALN.TTF", "arialn.ttf"],
    "ArialNarrow-Bold": ["ARIALNB.TTF", "arialnb.ttf"],
    "ArialNarrow-Italic": ["ARIALNI.TTF"],
    "ArialNarrow-BoldItalic": ["ARIALNBI.TTF"],
    "Calibri": ["calibri.ttf"],
    "Calibri-Bold": ["calibrib.ttf"],
    "Calibri-Italic": ["calibrii.ttf"],
    "Calibri-BoldItalic": ["calibriz.ttf"],
    "Georgia": ["georgia.ttf"],
    "Georgia-Bold": ["georgiab.ttf"],
    "Georgia-Italic": ["georgiai.ttf"],
    "Georgia-BoldItalic": ["georgiaz.ttf"],
    "SegoeUI": ["segoeui.ttf"],
    "SegoeUI-Bold": ["segoeuib.ttf"],
    "SegoeUI-Italic": ["segoeuii.ttf"],
    "SegoeUI-BoldItalic": ["segoeuiz.ttf"],
    "Verdana": ["verdana.ttf"],
    "Verdana-Bold": ["verdanab.ttf"],
    "Verdana-Italic": ["verdanai.ttf"],
    "Verdana-BoldItalic": ["verdanaz.ttf"],
    "Consolas": ["consola.ttf"],
    "Consolas-Bold": ["consolab.ttf"],
    "Consolas-Italic": ["consolai.ttf"],
    "Consolas-BoldItalic": ["consolaz.ttf"],
}

_BUILTIN_FAMILIES = {
    "Helvetica": ("Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"),
    "Times-Roman": ("Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"),
    "Times": ("Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"),
    "Courier": ("Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"),
}
_BUILTIN_FALLBACK = {
    "Handwriting": "Helvetica-Oblique", "Script": "Times-Italic", "Script-Bold": "Times-BoldItalic",
    "Print": "Helvetica-Oblique", "Print-Bold": "Helvetica-BoldOblique",
}
_registered: dict[str, str] = {}


def find_font_file(name: str) -> Path | None:
    """Locate the TTF file for a logical font name (see FONT_CANDIDATES) or a file name."""
    candidates = FONT_CANDIDATES.get(name, [name])
    for d in _FONT_DIRS:
        for c in candidates:
            p = d / c
            if p.exists():
                return p
    p = Path(name)
    return p if p.suffix.lower() in (".ttf", ".otf") and p.exists() else None


def register_ttf(name: str, path: str | os.PathLike) -> str:
    """Register a TrueType font file with reportlab under ``name``; returns ``name``."""
    if name not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(name, str(path)))
    _registered[name] = str(path)
    return name


def font(name: str, fallback: str | None = None) -> str:
    """Return a usable reportlab font name.

    Built-ins (Helvetica, Times-Roman, Courier and their variants) are returned as-is.
    Logical names from FONT_CANDIDATES ("Handwriting" -> Ink Free, "Script" -> Segoe Script,
    "Print" -> Segoe Print, "Arial", "Calibri", "Georgia", ...) are registered on first use.
    If the TTF is not installed, a built-in fallback is returned so generators still run.
    """
    if name in pdfmetrics.standardFonts:
        return name
    if name in pdfmetrics.getRegisteredFontNames():
        return name
    path = find_font_file(name)
    if path is not None:
        return register_ttf(name, path)
    fb = fallback or _BUILTIN_FALLBACK.get(name)
    if fb is None:
        base = name.split("-")[0]
        suffix = name[len(base):]
        fb = {"-Bold": "Helvetica-Bold", "-Italic": "Helvetica-Oblique",
              "-BoldItalic": "Helvetica-BoldOblique"}.get(suffix, "Helvetica")
    return fb


def bullet_font() -> str:
    """A font whose bullet (U+2022) extracts as real Unicode text.

    Reportlab's built-in Type 1 fonts (Helvetica, Times, Courier) have no ToUnicode map
    for the bullet, so pdfplumber returns "(cid:127)". Embedded TTF subsets do map it.
    """
    for name in ("Arial", "SegoeUI", "Calibri", "Verdana"):
        f = font(name, fallback="")
        if f == name:
            return f
    return "Helvetica"


def font_family(name: str) -> str:
    """Register a regular/bold/italic family so Paragraph <b>/<i> markup works.

    ``name`` is "Helvetica", "Times-Roman", "Courier" or a TTF family from FONT_CANDIDATES
    ("Arial", "Calibri", "Georgia", "SegoeUI", "Verdana", "ArialNarrow", "Consolas").
    Returns the regular font name to use as ``base_font``; falls back to Helvetica.
    """
    if name in _BUILTIN_FAMILIES:
        return _BUILTIN_FAMILIES[name][0]
    regular = font(name, fallback="")
    if regular != name:
        return "Helvetica"
    from reportlab.lib.fonts import addMapping
    bold = font(f"{name}-Bold", fallback=name)
    italic = font(f"{name}-Italic", fallback=name)
    bolditalic = font(f"{name}-BoldItalic", fallback=bold)
    for b, i, f in ((0, 0, regular), (1, 0, bold), (0, 1, italic), (1, 1, bolditalic)):
        addMapping(name, b, i, f)
    return regular


def _bold_of(base: str) -> str:
    for fam in _BUILTIN_FAMILIES.values():
        if base == fam[0]:
            return fam[1]
    cand = f"{base}-Bold"
    return font(cand, fallback="Helvetica-Bold")


def _italic_of(base: str) -> str:
    for fam in _BUILTIN_FAMILIES.values():
        if base == fam[0]:
            return fam[2]
    return font(f"{base}-Italic", fallback="Helvetica-Oblique")


def _pil_font(name: str, px: int) -> ImageFont.ImageFont:
    path = find_font_file(name) or find_font_file("Arial-Bold") or find_font_file("Arial")
    if path is not None:
        return ImageFont.truetype(str(path), px)
    return ImageFont.load_default(size=px)


def handwriting_image(text: str, font: str = "Script", px: int = 56,
                      color: Any = (20, 40, 140), rotation: float = -1.5,
                      pad: int = 6) -> Image.Image:
    """Render handwriting (e.g. a signature) to a transparent RGBA image.

    The result is an IMAGE, so the text is not extractable from the PDF. Use it for
    signatures and scribbles; use ``font("Handwriting")`` text when the handwritten value
    must stay extractable.
    """
    f = _pil_font(font, px)
    rgb = _rgb255(color)
    left, top, right, bottom = f.getbbox(text)
    w, h = right - left + 2 * pad, bottom - top + 2 * pad
    img = Image.new("RGBA", (max(w, 1), max(h, 1)), (0, 0, 0, 0))
    ImageDraw.Draw(img).text((pad - left, pad - top), text, font=f, fill=rgb + (235,))
    if rotation:
        img = img.rotate(rotation, resample=Image.Resampling.BICUBIC, expand=True)
    return img


def _image_reader(img: Image.Image | str | os.PathLike) -> ImageReader:
    if isinstance(img, Image.Image):
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        return ImageReader(buf)
    return ImageReader(str(img))


# --------------------------------------------------------------------------------------
# Watermark (image, never text), banner, logos, checkboxes and other canvas primitives
# --------------------------------------------------------------------------------------

_WATERMARK_CACHE: dict[tuple, bytes] = {}


def watermark_image(text: str = "SYNTHETIC", color: Any = (155, 28, 28),
                    fill_alpha: int = 10, stroke_alpha: int = 46, px: int = 260) -> Image.Image:
    """Outlined watermark word rendered as an RGBA image (not text)."""
    key = (text, tuple(_rgb255(color)), fill_alpha, stroke_alpha, px)
    if key not in _WATERMARK_CACHE:
        f = _pil_font("Arial-Bold", px)
        stroke = max(2, px // 45)
        left, top, right, bottom = f.getbbox(text, stroke_width=stroke)
        pad = stroke * 3
        img = Image.new("RGBA", (right - left + 2 * pad, bottom - top + 2 * pad), (0, 0, 0, 0))
        rgb = _rgb255(color)
        ImageDraw.Draw(img).text((pad - left, pad - top), text, font=f,
                                 fill=rgb + (fill_alpha,), stroke_width=stroke,
                                 stroke_fill=rgb + (stroke_alpha,))
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        _WATERMARK_CACHE[key] = buf.getvalue()
    return Image.open(io.BytesIO(_WATERMARK_CACHE[key]))


def draw_watermark(c: rl_canvas.Canvas, page_w: float, page_h: float, text: str = "SYNTHETIC",
                   angle: float = 40.0, width_frac: float = 0.62, color: Any = (155, 28, 28),
                   opacity: float = 1.0) -> None:
    """Draw a large diagonal watermark as an IMAGE (keeps text extraction clean)."""
    img = watermark_image(text, color=color)
    if opacity < 1.0:
        a = img.getchannel("A").point(lambda v: int(v * opacity))
        img.putalpha(a)
    diag = math.hypot(page_w, page_h)
    w = diag * width_frac
    h = w * img.height / img.width
    c.saveState()
    c.translate(page_w / 2, page_h / 2)
    c.rotate(angle)
    c.drawImage(_image_reader(img), -w / 2, -h / 2, width=w, height=h, mask="auto")
    c.restoreState()


def draw_banner(c: rl_canvas.Canvas, page_w: float, page_h: float, position: str = "footer",
                y: float | None = None, size: float = 7.0, color: Any = BANNER_RED,
                text: str = BANNER_TEXT, max_width: float | None = None) -> None:
    """Draw the mandatory synthetic banner as extractable text, centred.

    position: "footer" (baseline y=22), "header" (near the top edge), or give an explicit
    baseline ``y``. The font shrinks (down to 4.5 pt) to stay on one line; on very narrow
    labels it then wraps onto two lines (line 2 at ``y``), which still extracts as one
    contiguous banner. Keep other text off the banner's line(s).
    """
    fname = "Helvetica-Bold"
    max_width = max_width or (page_w - 36)
    while size > 4.5 and pdfmetrics.stringWidth(text, fname, size) > max_width:
        size -= 0.25
    if y is None:
        y = 22.0 if position == "footer" else page_h - 16.0
    cx = page_w / 2
    lines = [text]
    if pdfmetrics.stringWidth(text, fname, size) > max_width and " - " in text:
        head, tail = text.split(" - ", 1)
        lines = [head + " -", tail]
    c.saveState()
    c.setFillColor(to_color(color))
    c.setFont(fname, size)
    for k, line in enumerate(lines):
        c.drawCentredString(cx, y + (len(lines) - 1 - k) * size * 1.15, line)
    c.restoreState()


def draw_logo(c: rl_canvas.Canvas, kind: str, x: float, y: float, size: float,
              color: Any = "#1F4E79", accent: Any = "#6FA8DC") -> None:
    """Draw a simple vector logo mark with lower-left corner (x, y).

    kinds: cross, shield, leaf, circle, house, pill, heart, waves, star, none.
    Shapes only: logos never contain text.
    """
    if kind in (None, "none"):
        return
    col, acc = to_color(color), to_color(accent)
    s = size
    c.saveState()
    c.translate(x, y)
    c.setLineJoin(1)
    c.setLineCap(1)
    if kind == "cross":
        c.setFillColor(col)
        c.roundRect(0, 0, s, s, s * 0.18, stroke=0, fill=1)
        c.setFillColor(colors.white)
        t = s * 0.22
        c.rect(s / 2 - t / 2, s * 0.18, t, s * 0.64, stroke=0, fill=1)
        c.rect(s * 0.18, s / 2 - t / 2, s * 0.64, t, stroke=0, fill=1)
    elif kind == "shield":
        p = c.beginPath()
        p.moveTo(s * 0.5, s)
        p.curveTo(s * 0.75, s * 0.92, s * 0.9, s * 0.9, s * 0.95, s * 0.88)
        p.curveTo(s * 0.95, s * 0.4, s * 0.8, s * 0.15, s * 0.5, 0)
        p.curveTo(s * 0.2, s * 0.15, s * 0.05, s * 0.4, s * 0.05, s * 0.88)
        p.curveTo(s * 0.1, s * 0.9, s * 0.25, s * 0.92, s * 0.5, s)
        p.close()
        c.setFillColor(col)
        c.drawPath(p, stroke=0, fill=1)
        c.setStrokeColor(colors.white)
        c.setLineWidth(s * 0.09)
        c.line(s * 0.3, s * 0.5, s * 0.45, s * 0.35)
        c.line(s * 0.45, s * 0.35, s * 0.72, s * 0.66)
    elif kind == "leaf":
        for i, (cc, dx) in enumerate(((col, 0.0), (acc, 0.22))):
            p = c.beginPath()
            p.moveTo(s * (0.15 + dx), s * 0.05)
            p.curveTo(s * (0.0 + dx), s * 0.6, s * (0.45 + dx), s * 0.95, s * (0.78 + dx * 0.5), s * 0.98)
            p.curveTo(s * (0.8 + dx * 0.5), s * 0.55, s * (0.55 + dx), s * 0.15, s * (0.15 + dx), s * 0.05)
            p.close()
            c.setFillColor(cc)
            c.drawPath(p, stroke=0, fill=1)
    elif kind == "circle":
        c.setFillColor(col)
        c.circle(s / 2, s / 2, s / 2, stroke=0, fill=1)
        c.setFillColor(acc)
        c.circle(s / 2, s / 2, s * 0.32, stroke=0, fill=1)
        c.setFillColor(colors.white)
        c.circle(s / 2, s / 2, s * 0.14, stroke=0, fill=1)
    elif kind == "house":
        c.setFillColor(col)
        p = c.beginPath()
        p.moveTo(0, s * 0.52)
        p.lineTo(s * 0.5, s * 0.98)
        p.lineTo(s, s * 0.52)
        p.lineTo(s * 0.86, s * 0.52)
        p.lineTo(s * 0.86, 0)
        p.lineTo(s * 0.14, 0)
        p.lineTo(s * 0.14, s * 0.52)
        p.close()
        c.drawPath(p, stroke=0, fill=1)
        c.setFillColor(colors.white)
        c.rect(s * 0.4, 0, s * 0.2, s * 0.3, stroke=0, fill=1)
        c.setFillColor(acc)
        c.circle(s * 0.5, s * 0.58, s * 0.09, stroke=0, fill=1)
    elif kind == "pill":
        c.translate(s / 2, s / 2)
        c.rotate(35)
        w, h = s * 0.95, s * 0.42
        c.setFillColor(col)
        c.roundRect(-w / 2, -h / 2, w, h, h / 2, stroke=0, fill=1)
        c.setFillColor(acc)
        p = c.beginPath()
        p.moveTo(0, -h / 2)
        p.lineTo(w / 2 - h / 2, -h / 2)
        p.arcTo(w / 2 - h, -h / 2, w / 2, h / 2, -90, 180)
        p.lineTo(0, h / 2)
        p.close()
        c.drawPath(p, stroke=0, fill=1)
    elif kind == "heart":
        c.setFillColor(col)
        p = c.beginPath()
        p.moveTo(s * 0.5, s * 0.05)
        p.curveTo(s * 0.1, s * 0.35, 0, s * 0.6, s * 0.08, s * 0.8)
        p.curveTo(s * 0.18, s * 1.02, s * 0.45, s * 0.98, s * 0.5, s * 0.75)
        p.curveTo(s * 0.55, s * 0.98, s * 0.82, s * 1.02, s * 0.92, s * 0.8)
        p.curveTo(s, s * 0.6, s * 0.9, s * 0.35, s * 0.5, s * 0.05)
        p.close()
        c.drawPath(p, stroke=0, fill=1)
        c.setStrokeColor(colors.white)
        c.setLineWidth(s * 0.06)
        c.line(s * 0.18, s * 0.55, s * 0.38, s * 0.55)
        c.line(s * 0.38, s * 0.55, s * 0.46, s * 0.72)
        c.line(s * 0.46, s * 0.72, s * 0.56, s * 0.38)
        c.line(s * 0.56, s * 0.38, s * 0.64, s * 0.55)
        c.line(s * 0.64, s * 0.55, s * 0.82, s * 0.55)
    elif kind == "waves":
        c.setStrokeColor(col)
        c.setLineWidth(s * 0.1)
        for i in range(3):
            yy = s * (0.25 + 0.25 * i)
            p = c.beginPath()
            p.moveTo(0, yy)
            p.curveTo(s * 0.25, yy + s * 0.15, s * 0.5, yy - s * 0.15, s * 0.75, yy)
            p.curveTo(s * 0.85, yy + s * 0.06, s * 0.95, yy + s * 0.06, s, yy)
            c.setStrokeColor(col if i != 1 else acc)
            c.drawPath(p, stroke=1, fill=0)
    elif kind == "star":
        c.setFillColor(col)
        p = c.beginPath()
        for i in range(10):
            r = s / 2 if i % 2 == 0 else s * 0.2
            a = math.pi / 2 + i * math.pi / 5
            px, py = s / 2 + r * math.cos(a), s / 2 + r * math.sin(a)
            p.moveTo(px, py) if i == 0 else p.lineTo(px, py)
        p.close()
        c.drawPath(p, stroke=0, fill=1)
    else:
        raise ValueError(f"unknown logo kind {kind!r}")
    c.restoreState()


def draw_checkbox(c: rl_canvas.Canvas, x: float, baseline: float, checked: bool,
                  size: float = 9.0, label: str | None = None, font_name: str = "Helvetica",
                  font_size: float | None = None, mark: str = "x", marker: str = "invisible",
                  color: Any = colors.black, mark_color: Any = None) -> float:
    """Draw a checkbox at (x, baseline) and return the x position after it (and its label).

    The box and the check mark are vector shapes. An extractable text marker "[X]" or
    "[ ]" is laid over the box as invisible text (PDF text render mode 3, as OCR text
    layers do), squeezed to the box width; ``marker="none"`` omits it. The label follows
    after a 4 pt gap so extraction reads e.g. "[X] Yes [ ] No".
    mark: "x" (two strokes) or "check" (tick).
    """
    fs = font_size or size
    box = fs * 0.92
    by = baseline - fs * 0.13
    c.saveState()
    c.setStrokeColor(to_color(color))
    c.setLineWidth(0.7)
    c.rect(x, by, box, box, stroke=1, fill=0)
    if checked:
        c.setStrokeColor(to_color(mark_color, to_color(color)))
        c.setLineWidth(max(0.9, box * 0.13))
        inset = box * 0.2
        if mark == "check":
            c.line(x + inset, by + box * 0.5, x + box * 0.42, by + inset)
            c.line(x + box * 0.42, by + inset, x + box - inset * 0.6, by + box - inset * 0.4)
        else:
            c.line(x + inset, by + inset, x + box - inset, by + box - inset)
            c.line(x + inset, by + box - inset, x + box - inset, by + inset)
    if marker != "none":
        token = "[X]" if checked else "[ ]"
        t = c.beginText()
        t.setFont(font_name, fs)
        natural = pdfmetrics.stringWidth(token, font_name, fs)
        t.setTextRenderMode(3)
        t.setHorizScale(100.0 * box / natural)
        t.setTextOrigin(x, baseline)
        t.textOut(token)
        c.drawText(t)
    c.restoreState()
    end = x + box
    if label:
        c.saveState()
        c.setFont(font_name, fs)
        c.setFillColor(to_color(color))
        c.drawString(end + 4, baseline, label)
        c.restoreState()
        end += 4 + pdfmetrics.stringWidth(label, font_name, fs)
    return end


def draw_wrapped(c: rl_canvas.Canvas, text: str, x: float, y: float, width: float,
                 font_name: str = "Helvetica", size: float = 9, leading: float | None = None,
                 color: Any = colors.black, align: str = "left") -> float:
    """Draw word-wrapped text with the first baseline at y; returns the next baseline."""
    leading = leading or size * 1.25
    c.saveState()
    c.setFont(font_name, size)
    c.setFillColor(to_color(color))
    for para in str(text).split("\n"):
        for line in simpleSplit(para, font_name, size, width) or [""]:
            if align == "center":
                c.drawCentredString(x + width / 2, y, line)
            elif align == "right":
                c.drawRightString(x + width, y, line)
            else:
                c.drawString(x, y, line)
            y -= leading
    c.restoreState()
    return y


def draw_signature_line(c: rl_canvas.Canvas, x: float, y: float, width: float,
                        label: str = "Signature", signature: str | None = None,
                        signature_font: str = "Script", as_image: bool = True,
                        date_value: str | None = None, date_label: str | None = "Date",
                        printed_name: str | None = None, label_size: float = 7,
                        ink: Any = INK_BLUE) -> float:
    """Draw a signature line whose rule sits at height y; returns the y below the block.

    The handwritten signature is drawn as an image by default (not extractable, like a real
    wet signature); pass as_image=False to draw it with a handwriting TTF (extractable).
    The date (if any) is typed text at the right so it stays extractable.
    """
    sig_w = width * (0.68 if date_label else 1.0)
    c.saveState()
    c.setStrokeColor(colors.black)
    c.setLineWidth(0.6)
    c.line(x, y, x + sig_w, y)
    if date_label:
        dx = x + sig_w + width * 0.05
        c.line(dx, y, x + width, y)
    c.setFont("Helvetica", label_size)
    c.setFillColor(colors.HexColor("#333333"))
    c.drawString(x, y - label_size - 2, label)
    if date_label:
        c.drawString(dx, y - label_size - 2, date_label)
    if printed_name:
        c.setFont("Helvetica", label_size + 1)
        c.setFillColor(colors.black)
        c.drawString(x, y - 2 * label_size - 6, printed_name)
    if signature:
        if as_image:
            img = handwriting_image(signature, font=signature_font, px=72, color=ink)
            h = 24.0
            w = h * img.width / img.height
            if w > sig_w * 0.95:
                w = sig_w * 0.95
                h = w * img.height / img.width
            c.drawImage(_image_reader(img), x + 6, y - 2, width=w, height=h, mask="auto")
        else:
            fn = font(signature_font)
            c.setFont(fn, 15)
            c.setFillColor(to_color(ink))
            c.drawString(x + 6, y + 4, signature)
    if date_value and date_label:
        c.setFont("Helvetica", 9)
        c.setFillColor(colors.black)
        c.drawString(dx + 4, y + 3, date_value)
    c.restoreState()
    return y - (2 * label_size + 10 if printed_name else label_size + 6)


# --------------------------------------------------------------------------------------
# Letterhead
# --------------------------------------------------------------------------------------

@dataclass
class Letterhead:
    """Organisation letterhead. ``org`` should end with "(Synthetic)".

    Contact details must be fictional: phones in 555-0100..555-0199, emails/websites on
    example.com / example.org.
    style: "classic" (logo + name left, contact block right, double rule),
           "centered" (logo above centred name, one contact line), or
           "band" (coloured band with white name).
    """

    org: str
    address_lines: Sequence[str] = ()
    phone: str | None = None
    fax: str | None = None
    email: str | None = None
    website: str | None = None
    department: str | None = None
    tagline: str | None = None
    logo: str = "cross"
    color: str = "#1F4E79"
    accent: str = "#6FA8DC"
    style: str = "classic"
    font: str = "Helvetica"

    @property
    def height(self) -> float:
        return {"classic": 62.0, "centered": 78.0, "band": 66.0}.get(self.style, 62.0)

    def contact_lines(self) -> list[str]:
        lines = list(self.address_lines)
        pf = []
        if self.phone:
            pf.append(f"Tel {self.phone}")
        if self.fax:
            pf.append(f"Fax {self.fax}")
        if pf:
            lines.append("  |  ".join(pf))
        ew = [v for v in (self.email, self.website) if v]
        if ew:
            lines.append("  |  ".join(ew))
        return lines


def draw_letterhead(c: rl_canvas.Canvas, lh: Letterhead, page_w: float, page_h: float,
                    top: float = 30.0, left: float = 54.0, right: float = 54.0) -> float:
    """Draw ``lh`` starting ``top`` points below the page top; returns the y of its bottom."""
    bold = _bold_of(lh.font)
    reg = lh.font
    col = to_color(lh.color)
    y_top = page_h - top
    c.saveState()
    if lh.style == "centered":
        logo = 26
        draw_logo(c, lh.logo, page_w / 2 - logo / 2, y_top - logo, logo, lh.color, lh.accent)
        c.setFillColor(col)
        c.setFont(bold, 14)
        c.drawCentredString(page_w / 2, y_top - logo - 15, lh.org)
        sub = lh.department or lh.tagline
        y = y_top - logo - 26
        if sub:
            c.setFont(reg, 8.5)
            c.setFillColor(colors.HexColor("#444444"))
            c.drawCentredString(page_w / 2, y, sub)
            y -= 10
        c.setFont(reg, 7.5)
        c.setFillColor(colors.HexColor("#333333"))
        c.drawCentredString(page_w / 2, y, "  |  ".join(lh.contact_lines()))
        bottom = y_top - lh.height
        c.setStrokeColor(col)
        c.setLineWidth(1.2)
        c.line(left, bottom + 2, page_w - right, bottom + 2)
    elif lh.style == "band":
        band_h = 38
        c.setFillColor(col)
        c.rect(0, y_top - band_h + 10, page_w, band_h, stroke=0, fill=1)
        draw_logo(c, lh.logo, left, y_top - band_h + 16, 26, colors.white, lh.accent)
        c.setFillColor(colors.white)
        c.setFont(bold, 15)
        c.drawString(left + 34, y_top - 10, lh.org)
        sub = lh.department or lh.tagline
        if sub:
            c.setFont(reg, 8.5)
            c.drawString(left + 34, y_top - 21, sub)
        c.setFillColor(colors.HexColor("#333333"))
        c.setFont(reg, 7.5)
        c.drawString(left, y_top - band_h, "  |  ".join(lh.contact_lines()))
        bottom = y_top - lh.height
        c.setStrokeColor(to_color(lh.accent))
        c.setLineWidth(0.8)
        c.line(left, bottom + 4, page_w - right, bottom + 4)
    else:  # classic
        logo = 40
        draw_logo(c, lh.logo, left, y_top - logo, logo, lh.color, lh.accent)
        c.setFillColor(col)
        c.setFont(bold, 15)
        c.drawString(left + logo + 10, y_top - 16, lh.org)
        sub = lh.department or lh.tagline
        if sub:
            c.setFont(reg, 8.5)
            c.setFillColor(colors.HexColor("#444444"))
            c.drawString(left + logo + 10, y_top - 29, sub)
        if lh.department and lh.tagline:
            c.setFont(_italic_of(reg), 7.5)
            c.drawString(left + logo + 10, y_top - 39, lh.tagline)
        c.setFont(reg, 7.5)
        c.setFillColor(colors.HexColor("#333333"))
        y = y_top - 6
        for line in lh.contact_lines():
            c.drawRightString(page_w - right, y, line)
            y -= 9
        bottom = y_top - lh.height
        c.setStrokeColor(col)
        c.setLineWidth(1.6)
        c.line(left, bottom + 6, page_w - right, bottom + 6)
        c.setStrokeColor(to_color(lh.accent))
        c.setLineWidth(0.6)
        c.line(left, bottom + 3, page_w - right, bottom + 3)
    c.restoreState()
    return y_top - lh.height


# --------------------------------------------------------------------------------------
# Page chrome (banner, page numbers, footers) drawn in a final pass so "Page X of Y" works
# --------------------------------------------------------------------------------------

@dataclass
class PageChrome:
    """What gets stamped on every page after layout (when the page total is known)."""

    banner_position: str = "footer"         # "footer", "header" or "both"
    page_numbers: bool = True
    page_number_format: str = "Page {page} of {total}"
    footer_left: str | None = None
    footer_right: str | None = None          # replaces page number position if page_numbers=False
    watermark: bool = False                  # drawn here only for open_canvas documents
    watermark_text: str = "SYNTHETIC"
    margin_left: float = 54.0
    margin_right: float = 54.0
    font: str = "Helvetica"

    def draw(self, c: rl_canvas.Canvas, page: int, total: int) -> None:
        w, h = c._pagesize
        if self.watermark:
            draw_watermark(c, w, h, self.watermark_text)
        c.saveState()
        c.setFont(self.font, 7.5)
        c.setFillColor(colors.HexColor("#444444"))
        y = 36.0
        if self.footer_left:
            c.drawString(self.margin_left, y, self.footer_left.format(page=page, total=total))
        right = None
        if self.page_numbers:
            right = self.page_number_format.format(page=page, total=total)
        elif self.footer_right:
            right = self.footer_right.format(page=page, total=total)
        if right:
            c.drawRightString(w - self.margin_right, y, right)
        c.restoreState()
        if self.banner_position in ("footer", "both"):
            draw_banner(c, w, h, "footer")
        if self.banner_position in ("header", "both"):
            draw_banner(c, w, h, "header")


def make_numbered_canvas(chrome: PageChrome, document_date: str | None = None):
    """Return a Canvas subclass that defers page chrome until the page total is known."""

    class _NumberedCanvas(rl_canvas.Canvas):
        def __init__(self, *args, **kwargs):
            kwargs.setdefault("invariant", 1)
            super().__init__(*args, **kwargs)
            fmt = _pdf_date_formatter(document_date)
            if fmt:
                self.setDateFormatter(fmt)
            self._dg_states: list[dict] = []

        def showPage(self):  # noqa: N802 (reportlab API)
            self._dg_states.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._dg_states)
            for i, state in enumerate(self._dg_states, start=1):
                self.__dict__.update(state)
                chrome.draw(self, i, total)
                rl_canvas.Canvas.showPage(self)
            rl_canvas.Canvas.save(self)

    return _NumberedCanvas


def open_canvas(out_path: str | os.PathLike, *, title: str, author: str = "",
                subject: str = "", document_date: str | None = None,
                pagesize: Sequence[float] | str = LETTER, banner: str = "footer",
                page_numbers: bool = True, page_number_format: str = "Page {page} of {total}",
                footer_left: str | None = None, watermark: bool = False,
                creator: str = "Synthetic demonstration generator") -> rl_canvas.Canvas:
    """Open a reportlab canvas for free-form layouts (labels, logs, hand-built forms).

    Draw each page, call ``c.showPage()`` after every page and ``c.save()`` at the end.
    The banner, page numbers ("Page X of Y") and optional image watermark are stamped on
    every page automatically when you save.
    """
    if isinstance(pagesize, str):
        pagesize = PAGE_SIZES[pagesize.lower()]
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    chrome = PageChrome(banner_position=banner, page_numbers=page_numbers,
                        page_number_format=page_number_format, footer_left=footer_left,
                        watermark=watermark)
    cls = make_numbered_canvas(chrome, document_date)
    c = cls(str(out_path), pagesize=tuple(pagesize))
    c.setTitle(title)
    c.setAuthor(author)
    c.setSubject(subject or title)
    c.setCreator(creator)
    c.setKeywords("synthetic, demonstration, fictional")
    return c


# --------------------------------------------------------------------------------------
# Flowables
# --------------------------------------------------------------------------------------

class CheckboxGroup(Flowable):
    """A prompt followed by checkbox options, laid out inline (wrapping) or one per line.

    Extracts as e.g. "Fall in the past 12 months? [ ] Yes [X] No".
    """

    def __init__(self, options: Sequence[tuple[str, bool]], prompt: str | None = None,
                 font_name: str = "Helvetica", size: float = 9.0, layout: str = "inline",
                 gap: float = 12.0, prompt_font: str | None = None, mark: str = "x",
                 marker: str = "invisible", indent: float = 0.0):
        super().__init__()
        self.options = [(str(lbl), bool(chk)) for lbl, chk in options]
        self.prompt = prompt
        self.font_name = font_name
        self.size = size
        self.layout = layout
        self.gap = gap
        self.prompt_font = prompt_font or font_name
        self.mark = mark
        self.marker = marker
        self.indent = indent
        self._lines: list[list[tuple]] = []

    def _option_width(self, label: str) -> float:
        return self.size * 0.92 + 4 + pdfmetrics.stringWidth(label, self.font_name, self.size)

    def wrap(self, availWidth, availHeight):  # noqa: N803
        self._lines = []
        line: list[tuple] = []
        x = 0.0
        if self.prompt:
            words = simpleSplit(self.prompt, self.prompt_font, self.size, availWidth)
            for i, w in enumerate(words):
                tw = pdfmetrics.stringWidth(w, self.prompt_font, self.size)
                if i < len(words) - 1:
                    self._lines.append([("text", w, 0.0)])
                else:
                    line = [("text", w, 0.0)]
                    x = tw + self.gap
        if self.layout == "vertical":
            if line:
                self._lines.append(line)
                line = []
            for lbl, chk in self.options:
                self._lines.append([("box", lbl, chk, self.indent)])
        else:
            for lbl, chk in self.options:
                ow = self._option_width(lbl)
                if line and x + ow > availWidth:
                    self._lines.append(line)
                    line, x = [], self.indent
                line.append(("box", lbl, chk, x))
                x += ow + self.gap
            if line:
                self._lines.append(line)
        self.width = availWidth
        self.height = len(self._lines) * self.size * 1.45
        return self.width, self.height

    def draw(self):
        c = self.canv
        lead = self.size * 1.45
        y = self.height - self.size
        for line in self._lines:
            for item in line:
                if item[0] == "text":
                    c.setFont(self.prompt_font, self.size)
                    c.drawString(item[2], y, item[1])
                else:
                    _, lbl, chk, x = item
                    draw_checkbox(c, x, y, chk, label=lbl, font_name=self.font_name,
                                  font_size=self.size, mark=self.mark, marker=self.marker)
            y -= lead


class SignatureBlock(Flowable):
    """One or more signature lines side by side (see draw_signature_line)."""

    def __init__(self, entries: Sequence[dict], columns: int = 2, gutter: float = 24.0):
        super().__init__()
        self.entries = list(entries)
        self.columns = max(1, columns)
        self.gutter = gutter

    def wrap(self, availWidth, availHeight):  # noqa: N803
        rows = math.ceil(len(self.entries) / self.columns)
        self.width = availWidth
        self.row_h = 58.0
        self.height = rows * self.row_h
        return self.width, self.height

    def draw(self):
        col_w = (self.width - self.gutter * (self.columns - 1)) / self.columns
        for i, e in enumerate(self.entries):
            r, col = divmod(i, self.columns)
            x = col * (col_w + self.gutter)
            y = self.height - r * self.row_h - 30
            draw_signature_line(
                self.canv, x, y, col_w, label=e.get("label", "Signature"),
                signature=e.get("signature"), signature_font=e.get("signature_font", "Script"),
                as_image=e.get("as_image", True), date_value=e.get("date"),
                date_label=e.get("date_label", "Date"), printed_name=e.get("name"))


class _DrawingFlowable(Flowable):
    def __init__(self, width: float, height: float, fn: Callable[[rl_canvas.Canvas, float, float], None]):
        super().__init__()
        self.width, self.height, self.fn = width, height, fn

    def wrap(self, availWidth, availHeight):  # noqa: N803
        return self.width, self.height

    def draw(self):
        self.fn(self.canv, self.width, self.height)


def drawing_flowable(width: float, height: float,
                     fn: Callable[[rl_canvas.Canvas, float, float], None]) -> Flowable:
    """Wrap a canvas drawing function ``fn(c, w, h)`` (origin at the flowable's lower-left)."""
    return _DrawingFlowable(width, height, fn)


_MARKUP_RE = re.compile(r"</?(b|i|u|font|br|super|sub|strike|a|span|strong|em|para)\b|&[a-z]+;|&#\d+;", re.I)


def _para_text(text: Any, markup: bool | str) -> str:
    s = "" if text is None else str(text)
    if markup == "auto":
        markup = bool(_MARKUP_RE.search(s))
    s = s if markup else esc(s)
    return s.replace("\n", "<br/>")


# --------------------------------------------------------------------------------------
# DocBuilder
# --------------------------------------------------------------------------------------

class DocBuilder:
    """Flowing document builder (reportlab platypus) with the packet's conventions.

    Every page automatically gets the synthetic banner (footer by default), "Page X of Y",
    an optional footer_left (e.g. a form number) and optionally an image watermark.
    Page 1 gets the letterhead; later pages get ``running_header`` (e.g. patient name,
    MRN and DOB, as clinical documents print on every page).

    Methods append flowables to the story and return them; call ``build()`` at the end.
    ``markup="auto"`` treats text as reportlab markup only when it contains tags such as
    <b>; otherwise it is escaped (so "<140/90" is safe).
    """

    def __init__(self, out_path: str | os.PathLike, *, title: str, author: str = "",
                 subject: str = "", document_date: str | None = None,
                 creator: str = "Synthetic demonstration generator",
                 letterhead: Letterhead | None = None, letterhead_pages: str = "first",
                 running_header: str | None = None, footer_left: str | None = None,
                 banner_position: str = "footer", watermark: bool = False,
                 watermark_text: str = "SYNTHETIC", pagesize: Sequence[float] | str = LETTER,
                 margins: tuple[float, float, float, float] = (54, 54, 54, 60),
                 base_font: str = "Helvetica", font_size: float = 9.5,
                 accent: str | None = None, page_numbers: bool = True,
                 page_number_format: str = "Page {page} of {total}"):
        if isinstance(pagesize, str):
            pagesize = PAGE_SIZES[pagesize.lower()]
        self.out_path = Path(out_path)
        self.title = title
        self.author = author
        self.subject = subject or title
        self.document_date = document_date
        self.creator = creator
        self.letterhead = letterhead
        self.letterhead_pages = letterhead_pages
        self.running_header = running_header
        self.pagesize = tuple(pagesize)
        self.margins = margins
        self.base_font = font_family(base_font) if base_font not in pdfmetrics.standardFonts else base_font
        self.bold_font = _bold_of(self.base_font)
        self.italic_font = _italic_of(self.base_font)
        self.font_size = font_size
        self.accent = to_color(accent or (letterhead.color if letterhead else "#1F4E79"))
        self.watermark = watermark
        self.watermark_text = watermark_text
        self.chrome = PageChrome(banner_position=banner_position, page_numbers=page_numbers,
                                 page_number_format=page_number_format, footer_left=footer_left,
                                 margin_left=margins[0], margin_right=margins[1])
        self.story: list[Flowable] = []
        self._kt_stack: list[list[Flowable]] = []
        self.styles = self._make_styles()
        self.page_count: int | None = None

    # ----- geometry -------------------------------------------------------------------
    @property
    def width(self) -> float:
        """Usable frame width in points."""
        return self.pagesize[0] - self.margins[0] - self.margins[1]

    def _make_styles(self) -> dict[str, ParagraphStyle]:
        f, b, it, fs = self.base_font, self.bold_font, self.italic_font, self.font_size
        acc = self.accent
        S = {}
        S["body"] = ParagraphStyle("body", fontName=f, fontSize=fs, leading=fs * 1.3, spaceAfter=4)
        S["body_tight"] = ParagraphStyle("body_tight", parent=S["body"], spaceAfter=0)
        S["small"] = ParagraphStyle("small", parent=S["body"], fontSize=fs - 1.5, leading=(fs - 1.5) * 1.3)
        S["tiny"] = ParagraphStyle("tiny", parent=S["body"], fontSize=fs - 2.5, leading=(fs - 2.5) * 1.25,
                                   textColor=colors.HexColor("#444444"))
        S["bold"] = ParagraphStyle("bold", parent=S["body"], fontName=b)
        S["italic"] = ParagraphStyle("italic", parent=S["body"], fontName=it)
        S["center"] = ParagraphStyle("center", parent=S["body"], alignment=TA_CENTER)
        S["right"] = ParagraphStyle("right", parent=S["body"], alignment=TA_RIGHT)
        S["title"] = ParagraphStyle("title", fontName=b, fontSize=fs + 7, leading=(fs + 7) * 1.2,
                                    textColor=colors.black, spaceAfter=2)
        S["subtitle"] = ParagraphStyle("subtitle", fontName=f, fontSize=fs + 0.5, leading=(fs + 0.5) * 1.3,
                                       textColor=colors.HexColor("#444444"), spaceAfter=6)
        S["h1"] = ParagraphStyle("h1", fontName=b, fontSize=fs + 0.5, leading=(fs + 0.5) * 1.25,
                                 textColor=colors.white)
        S["h2"] = ParagraphStyle("h2", fontName=b, fontSize=fs + 1, leading=(fs + 1) * 1.25,
                                 textColor=acc, spaceBefore=8, spaceAfter=3)
        S["h3"] = ParagraphStyle("h3", fontName=b, fontSize=fs, leading=fs * 1.3, spaceBefore=5, spaceAfter=2)
        S["cell"] = ParagraphStyle("cell", fontName=f, fontSize=fs - 1, leading=(fs - 1) * 1.22)
        S["cell_bold"] = ParagraphStyle("cell_bold", parent=S["cell"], fontName=b)
        S["cell_header"] = ParagraphStyle("cell_header", parent=S["cell"], fontName=b)
        S["label"] = ParagraphStyle("label", fontName=b, fontSize=fs - 1.5, leading=(fs - 1.5) * 1.2,
                                    textColor=colors.HexColor("#333333"))
        S["label_tiny"] = ParagraphStyle("label_tiny", fontName=f, fontSize=fs - 3, leading=(fs - 3) * 1.2,
                                         textColor=colors.HexColor("#555555"))
        S["value"] = ParagraphStyle("value", fontName=f, fontSize=fs - 0.5, leading=(fs - 0.5) * 1.22)
        S["note"] = ParagraphStyle("note", parent=S["body"], fontSize=fs - 0.5, spaceAfter=0)
        S["mono"] = ParagraphStyle("mono", fontName="Courier", fontSize=fs - 1, leading=(fs - 1) * 1.25)
        # Bullets drawn in a built-in Type 1 font extract as "(cid:127)"; a TTF subset carries a
        # ToUnicode map, so the glyph extracts as U+2022.
        bf = bullet_font()
        for st in S.values():
            st.bulletFontName = bf
        return S

    def style(self, name: str = "body", **overrides) -> ParagraphStyle:
        """Return a named style, optionally a modified copy (fontSize=..., alignment=...)."""
        base = self.styles[name]
        if not overrides:
            return base
        if "fontSize" in overrides and "leading" not in overrides:
            overrides["leading"] = overrides["fontSize"] * 1.25
        if "alignment" in overrides and isinstance(overrides["alignment"], str):
            overrides["alignment"] = {"left": TA_LEFT, "center": TA_CENTER, "right": TA_RIGHT}[overrides["alignment"]]
        return ParagraphStyle(f"{name}_x", parent=base, **overrides)

    # ----- story ----------------------------------------------------------------------
    def add(self, *flowables: Flowable) -> Flowable | None:
        target = self._kt_stack[-1] if self._kt_stack else self.story
        target.extend(flowables)
        return flowables[-1] if flowables else None

    @contextlib.contextmanager
    def keep_together(self):
        """``with doc.keep_together(): ...`` keeps the enclosed flowables on one page."""
        self._kt_stack.append([])
        try:
            yield
        finally:
            items = self._kt_stack.pop()
            self.add(KeepTogether(items))

    def spacer(self, height: float = 6) -> Flowable:
        return self.add(Spacer(1, height))

    def page_break(self) -> Flowable:
        return self.add(PageBreak())

    def cond_page_break(self, height: float) -> Flowable:
        """Start a new page unless at least ``height`` points remain."""
        return self.add(CondPageBreak(height))

    def hr(self, thickness: float = 0.6, color: Any = "#999999", space: float = 4) -> Flowable:
        return self.add(HRFlowable(width="100%", thickness=thickness, color=to_color(color),
                                   spaceBefore=space, spaceAfter=space))

    def paragraph(self, text: str, style: str = "body", markup: bool | str = "auto",
                  **overrides) -> Flowable:
        """A wrapped paragraph. Styles: body, body_tight, small, tiny, bold, italic, center,
        right, note, mono, title, subtitle, h2, h3 (overrides: fontSize, alignment, ...)."""
        return self.add(Paragraph(_para_text(text, markup), self.style(style, **overrides)))

    def bullets(self, items: Iterable[str], style: str = "body", bullet: str = "\u2022",
                markup: bool | str = "auto", indent: float = 12) -> list[Flowable]:
        out = []
        st = self.style(style, leftIndent=indent, bulletIndent=2, spaceAfter=1.5,
                        bulletFontName=bullet_font())
        for it in items:
            out.append(self.add(Paragraph(_para_text(it, markup), st, bulletText=bullet)))
        return out

    def title_block(self, title: str, subtitle: str | None = None,
                    meta: Sequence[tuple[str, str]] | None = None, align: str = "left") -> Flowable:
        """Document title (e.g. "DISCHARGE SUMMARY") with optional subtitle and a right-hand
        mini meta table (e.g. [("Date of Service", "11/15/2026")])."""
        t_style = self.style("title", alignment=align)
        left: list[Flowable] = [Paragraph(_para_text(title, "auto"), t_style)]
        if subtitle:
            left.append(Paragraph(_para_text(subtitle, "auto"), self.style("subtitle", alignment=align)))
        if not meta:
            for fl in left:
                self.add(fl)
            return left[-1]
        rows = [[Paragraph(esc(k), self.styles["label"]), Paragraph(esc(v), self.styles["value"])] for k, v in meta]
        mt = Table(rows, colWidths=[self.width * 0.17, self.width * 0.2])
        mt.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                ("LEFTPADDING", (0, 0), (-1, -1), 2), ("RIGHTPADDING", (0, 0), (-1, -1), 2),
                                ("TOPPADDING", (0, 0), (-1, -1), 1), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
        outer = Table([[left, mt]], colWidths=[self.width * 0.62, self.width * 0.38])
        outer.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                   ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                                   ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
        return self.add(outer)

    def heading(self, text: str, level: int = 1, markup: bool | str = "auto") -> Flowable:
        """Section heading. level 0 = document title, 1 = shaded band (white text),
        2 = coloured bold with rule, 3 = bold run-in heading."""
        if level <= 0:
            return self.add(Paragraph(_para_text(text, markup), self.styles["title"]))
        if level == 1:
            t = Table([[Paragraph(_para_text(text, markup), self.styles["h1"])]], colWidths=[self.width])
            t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), self.accent),
                                   ("LEFTPADDING", (0, 0), (-1, -1), 5), ("TOPPADDING", (0, 0), (-1, -1), 2.5),
                                   ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]))
            self.add(Spacer(1, 6))
            out = self.add(t)
            self.add(Spacer(1, 4))
            return out
        if level == 2:
            out = self.add(Paragraph(_para_text(text, markup), self.styles["h2"]))
            self.add(HRFlowable(width="100%", thickness=0.6, color=self.accent, spaceBefore=0, spaceAfter=3))
            return out
        return self.add(Paragraph(_para_text(text, markup), self.styles["h3"]))

    def _cell(self, v: Any, style: str = "cell", markup: bool | str = "auto") -> Any:
        if isinstance(v, Flowable) or isinstance(v, list):
            return v
        return Paragraph(_para_text(v, markup), self.style(style) if isinstance(style, str) else style)

    def _widths(self, col_widths: Sequence[float] | None, n: int, total: float | None = None) -> list[float]:
        total = total or self.width
        if not col_widths:
            return [total / n] * n
        cw = [float(w) for w in col_widths]
        if all(w <= 1.0 for w in cw):
            s = sum(cw)
            return [total * w / s for w in cw]
        return cw

    def table(self, rows: Sequence[Sequence[Any]], header: Sequence[Any] | None = None,
              col_widths: Sequence[float] | None = None, font_size: float | None = None,
              zebra: bool = True, grid: str = "full", header_bg: Any = None,
              align: Sequence[str] | None = None, bold_first_col: bool = False,
              repeat_header: bool = True, markup: bool | str = "auto",
              extra_style: Sequence[tuple] | None = None) -> Table:
        """A wrapping table. ``col_widths`` in points, or fractions summing to ~1.

        grid: "full" (all lines), "horizontal" (row rules only), "box" (outer box) or "none".
        Each fact you plan to quote should fit in one row without wrapping inside cells;
        pdfplumber reads a row left to right only while every cell stays on one line.
        """
        cell_style = self.styles["cell"]
        if font_size:
            cell_style = self.style("cell", fontSize=font_size)
        hdr_style = ParagraphStyle("hdr", parent=cell_style, fontName=self.bold_font)
        bold_style = ParagraphStyle("cb", parent=cell_style, fontName=self.bold_font)
        n = max(len(r) for r in ([header] if header else []) + list(rows))
        aligns = list(align or ["left"] * n)

        def styled(st, i):
            a = aligns[i] if i < len(aligns) else "left"
            if a == "left":
                return st
            return ParagraphStyle(f"{st.name}_{a}", parent=st,
                                  alignment={"center": TA_CENTER, "right": TA_RIGHT}[a])

        data = []
        if header:
            data.append([self._cell(h, styled(hdr_style, i), markup) for i, h in enumerate(header)])
        for r in rows:
            data.append([self._cell(v, styled(bold_style if (bold_first_col and i == 0) else cell_style, i), markup)
                         for i, v in enumerate(r)] + [""] * (n - len(r)))
        t = Table(data, colWidths=self._widths(col_widths, n), repeatRows=1 if (header and repeat_header) else 0)
        line = colors.HexColor("#8A8A8A")
        cmds: list[tuple] = [
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]
        start = 1 if header else 0
        if header:
            cmds.append(("BACKGROUND", (0, 0), (-1, 0), to_color(header_bg, _tint(self.accent, 0.82))))
            cmds.append(("LINEBELOW", (0, 0), (-1, 0), 0.9, self.accent))
        if zebra and len(data) > start:
            cmds.append(("ROWBACKGROUNDS", (0, start), (-1, -1), [colors.white, colors.HexColor("#F3F5F8")]))
        if grid == "full":
            cmds.append(("GRID", (0, 0), (-1, -1), 0.4, line))
        elif grid == "horizontal":
            cmds.append(("LINEBELOW", (0, start), (-1, -1), 0.3, line))
            cmds.append(("LINEABOVE", (0, 0), (-1, 0), 0.6, line))
        elif grid == "box":
            cmds.append(("BOX", (0, 0), (-1, -1), 0.6, line))
        cmds.extend(extra_style or [])
        t.setStyle(TableStyle(cmds))
        return self.add(t)

    def label_values(self, pairs: Sequence[tuple], columns: int = 2, style: str = "inline",
                     label_width: float | None = None, font_size: float | None = None,
                     markup: bool | str = "auto", boxed: bool = True,
                     upper_labels: bool | None = None) -> Table:
        """Label/value grid, e.g. demographics.

        pairs: (label, value) or (label, value, span) where span = number of pair slots the
        entry covers (use span=columns for a full-width row).
        style: "inline"  label cell (shaded) then value cell, ``columns`` pairs per row
               "stacked" boxed cells with a tiny caps label above the value (form look)
               "plain"   bold label, value, no grid
        Keep values that will be quoted short enough not to wrap.
        """
        fs = font_size or self.font_size - 0.5
        val_st = ParagraphStyle("lv_val", fontName=self.base_font, fontSize=fs, leading=fs * 1.22)
        lab_st = ParagraphStyle("lv_lab", fontName=self.bold_font, fontSize=fs - 1, leading=(fs - 1) * 1.22,
                                textColor=colors.HexColor("#333333"))
        tiny_st = ParagraphStyle("lv_tiny", fontName=self.base_font, fontSize=max(5.5, fs - 3),
                                 leading=max(5.5, fs - 3) * 1.15, textColor=colors.HexColor("#555555"))
        upper = (style == "stacked") if upper_labels is None else upper_labels
        slots = columns
        rows: list[list[Any]] = []
        spans: list[tuple[int, int, int]] = []  # (row, first_slot, nslots)
        cur: list[Any] = []
        used = 0
        for p in pairs:
            label, value = p[0], p[1]
            span = int(p[2]) if len(p) > 2 else 1
            span = max(1, min(span, slots))
            if used + span > slots:
                cur.extend([None] * (slots - used))
                rows.append(cur)
                cur, used = [], 0
            if span > 1:
                spans.append((len(rows), used, span))
            cur.append((label, value))
            cur.extend(["SPAN"] * (span - 1))
            used += span
        if cur:
            cur.extend([None] * (slots - used))
            rows.append(cur)

        data: list[list[Any]] = []
        cmds: list[tuple] = [("VALIGN", (0, 0), (-1, -1), "TOP"),
                             ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                             ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]
        line = colors.HexColor("#8A8A8A")
        if style == "stacked":
            for r in rows:
                row = []
                for slot in r:
                    if slot in (None, "SPAN"):
                        row.append("")
                    else:
                        lab = str(slot[0]).upper() if upper else str(slot[0])
                        row.append([Paragraph(_para_text(lab, markup), tiny_st),
                                    Paragraph(_para_text(slot[1], markup), val_st)])
                data.append(row)
            widths = self._widths(None, slots)
            for (ri, s0, n) in spans:
                cmds.append(("SPAN", (s0, ri), (s0 + n - 1, ri)))
            if boxed:
                cmds.append(("GRID", (0, 0), (-1, -1), 0.5, line))
        else:
            lw = label_width or (self.width / slots) * 0.36
            vw = self.width / slots - lw
            widths = [lw, vw] * slots
            for ri, r in enumerate(rows):
                row = []
                for slot in r:
                    if slot is None:
                        row.extend(["", ""])
                    elif slot == "SPAN":
                        row.extend(["", ""])
                    else:
                        lab = str(slot[0]).upper() if upper else str(slot[0])
                        row.extend([Paragraph(_para_text(lab, markup), lab_st),
                                    Paragraph(_para_text(slot[1], markup), val_st)])
                data.append(row)
            for (ri, s0, n) in spans:
                cmds.append(("SPAN", (s0 * 2 + 1, ri), (s0 * 2 + 2 * n - 1, ri)))
            if style == "inline":
                for k in range(slots):
                    cmds.append(("BACKGROUND", (2 * k, 0), (2 * k, -1), _tint(self.accent, 0.88)))
                if boxed:
                    cmds.append(("GRID", (0, 0), (-1, -1), 0.4, line))
        t = Table(data, colWidths=widths)
        t.setStyle(TableStyle(cmds))
        return self.add(t)

    def checkboxes(self, options: Sequence[Any], prompt: str | None = None,
                   selected: Iterable[str] | None = None, layout: str = "inline",
                   font_size: float | None = None, mark: str = "x", marker: str = "invisible",
                   bold_prompt: bool = False) -> Flowable:
        """Checkbox options with an optional prompt on the same line.

        options: [(label, checked), ...] or [label, ...] with ``selected`` naming the
        checked labels. Extracts as "Prompt [X] Yes [ ] No".
        """
        opts = []
        sel = set(selected or [])
        for o in options:
            if isinstance(o, (tuple, list)):
                opts.append((str(o[0]), bool(o[1])))
            else:
                opts.append((str(o), str(o) in sel))
        fl = CheckboxGroup(opts, prompt=prompt, font_name=self.base_font,
                           size=font_size or self.font_size - 0.5, layout=layout, mark=mark,
                           marker=marker, prompt_font=self.bold_font if bold_prompt else self.base_font)
        self.add(fl)
        self.add(Spacer(1, 2))
        return fl

    def signature(self, entries: Sequence[dict], columns: int = 2) -> Flowable:
        """Signature lines. entry keys: label, signature (handwritten text), name (printed
        name under the line), date, date_label ("Date" or None), as_image (default True),
        signature_font ("Script", "Handwriting", "Print")."""
        self.add(Spacer(1, 6))
        return self.add(SignatureBlock(entries, columns=columns))

    def note(self, text: str, title: str | None = None, tone: str = "info",
             markup: bool | str = "auto") -> Flowable:
        """Bordered call-out box (tone "info" uses the accent colour, "warning" amber)."""
        border = self.accent if tone == "info" else colors.HexColor("#B7791F")
        bg = _tint(border, 0.9)
        body: list[Flowable] = []
        if title:
            body.append(Paragraph(_para_text(title, markup), self.styles["h3"]))
        body.append(Paragraph(_para_text(text, markup), self.styles["note"]))
        t = Table([[body]], colWidths=[self.width])
        t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.9, border), ("BACKGROUND", (0, 0), (-1, -1), bg),
                               ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                               ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
        self.add(Spacer(1, 4))
        out = self.add(t)
        self.add(Spacer(1, 4))
        return out

    def barcode(self, value: str, kind: str = "Code128", width: float | None = None,
                height: float = 28) -> Flowable:
        """Vector barcode (no human-readable text). Use obviously fake values, e.g. SYN000482."""
        from reportlab.graphics.barcode import createBarcodeDrawing
        if kind == "QR":
            d = createBarcodeDrawing("QR", value=value, barWidth=height, barHeight=height)
        else:
            d = createBarcodeDrawing(kind, value=value, humanReadable=False, barHeight=height,
                                     barWidth=0.9)
        if width:
            sx = width / d.width
            d.scale(sx, 1)
            d.width = width
        return self.add(d)

    def image(self, img: Image.Image | str | os.PathLike, width: float, height: float | None = None) -> Flowable:
        from reportlab.platypus import Image as RLImage
        if isinstance(img, Image.Image):
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            buf.seek(0)
            src = buf
            ar = img.height / img.width
        else:
            src = str(img)
            with Image.open(src) as im:
                ar = im.height / im.width
        return self.add(RLImage(src, width=width, height=height or width * ar))

    # ----- page templates -------------------------------------------------------------
    def _on_first(self, c: rl_canvas.Canvas, doc: BaseDocTemplate) -> None:
        w, h = self.pagesize
        if self.watermark:
            draw_watermark(c, w, h, self.watermark_text)
        if self.letterhead:
            draw_letterhead(c, self.letterhead, w, h, top=self._lh_top(),
                            left=self.margins[0], right=self.margins[1])

    def _on_later(self, c: rl_canvas.Canvas, doc: BaseDocTemplate) -> None:
        w, h = self.pagesize
        if self.watermark:
            draw_watermark(c, w, h, self.watermark_text)
        if self.letterhead and self.letterhead_pages == "all":
            draw_letterhead(c, self.letterhead, w, h, top=self._lh_top(),
                            left=self.margins[0], right=self.margins[1])
        elif self.running_header or self.letterhead:
            self._draw_running(c)

    def _lh_top(self) -> float:
        return 34.0 if self.chrome.banner_position in ("header", "both") else 28.0

    def _draw_running(self, c: rl_canvas.Canvas) -> None:
        w, h = self.pagesize
        y = h - self._lh_top() - 10
        c.saveState()
        c.setFont(self.bold_font, 8)
        c.setFillColor(colors.HexColor("#222222"))
        if self.running_header:
            c.drawString(self.margins[0], y, self.running_header)
        if self.letterhead:
            c.setFont(self.base_font, 7.5)
            c.setFillColor(colors.HexColor("#555555"))
            c.drawRightString(w - self.margins[1], y, self.letterhead.org)
        c.setStrokeColor(self.accent)
        c.setLineWidth(0.8)
        c.line(self.margins[0], y - 5, w - self.margins[1], y - 5)
        c.restoreState()

    def build(self) -> int:
        """Lay out the story and write the PDF. Returns the page count."""
        self.out_path.parent.mkdir(parents=True, exist_ok=True)
        w, h = self.pagesize
        left, right, top, bottom = self.margins
        hdr_extra = 10 if self.chrome.banner_position in ("header", "both") else 0
        first_top = (self._lh_top() + self.letterhead.height + 8) if self.letterhead else top + hdr_extra
        later_top = ((self._lh_top() + self.letterhead.height + 8)
                     if (self.letterhead and self.letterhead_pages == "all")
                     else (self._lh_top() + 26 if (self.running_header or self.letterhead) else top + hdr_extra))
        first_frame = Frame(left, bottom, w - left - right, h - first_top - bottom, id="first",
                            leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        later_frame = Frame(left, bottom, w - left - right, h - later_top - bottom, id="later",
                            leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        doc = BaseDocTemplate(
            str(self.out_path), pagesize=self.pagesize, title=self.title, author=self.author,
            subject=self.subject, creator=self.creator, keywords="synthetic, demonstration, fictional",
            invariant=1, leftMargin=left, rightMargin=right, topMargin=top, bottomMargin=bottom,
            pageTemplates=[
                PageTemplate(id="first", frames=[first_frame], onPage=self._on_first, autoNextPageTemplate="later"),
                PageTemplate(id="later", frames=[later_frame], onPage=self._on_later),
            ],
        )
        story = list(self.story)
        doc.build(story, canvasmaker=make_numbered_canvas(self.chrome, self.document_date))
        self.page_count = len(PdfReader(str(self.out_path)).pages)
        return self.page_count


# --------------------------------------------------------------------------------------
# Rendering helpers
# --------------------------------------------------------------------------------------

def render_page_image(pdf: str | os.PathLike | bytes, page: int = 1, dpi: float = 110,
                      grayscale: bool = False) -> Image.Image:
    """Rasterize one page (1-based) with pdfium and return a PIL image (RGB)."""
    src = pdf if isinstance(pdf, (bytes, bytearray)) else str(pdf)
    doc = pdfium.PdfDocument(src)
    try:
        pg = doc[page - 1]
        bmp = pg.render(scale=dpi / 72.0, grayscale=grayscale)
        img = bmp.to_pil().convert("RGB")
        pg.close()
    finally:
        doc.close()
    return img


def preview_png(pdf: str | os.PathLike, out_png: str | os.PathLike | None = None,
                page: int = 1, dpi: float = 80) -> Path:
    """Render a page to PNG for a visual check (default: _scratch/previews/<name>_p<N>.png)."""
    out = Path(out_png) if out_png else SCRATCH_DIR / "previews" / f"{Path(pdf).stem}_p{page}.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    render_page_image(pdf, page, dpi).save(out)
    return out


def render_label(draw_fn: Callable[[rl_canvas.Canvas, float, float], None], width_in: float,
                 height_in: float, dpi: int = 220, banner: bool = True,
                 banner_size: float = 5.0) -> tuple[Image.Image, str]:
    """Draw a small label (pharmacy label, wristband, card) with reportlab and rasterize it.

    ``draw_fn(c, w, h)`` draws in points. When ``banner`` is true the synthetic banner is
    printed along the bottom edge (shrunk to fit). Returns (PIL image, extracted text); the
    text is a ready-made ground-truth transcription for photo_from_images manifests.
    """
    w, h = width_in * inch, height_in * inch
    buf = io.BytesIO()
    c = rl_canvas.Canvas(buf, pagesize=(w, h), invariant=1)
    c.setFillColor(colors.white)
    c.rect(0, 0, w, h, stroke=0, fill=1)
    c.setFillColor(colors.black)
    draw_fn(c, w, h)
    if banner:
        draw_banner(c, w, h, y=3.5, size=banner_size, max_width=w - 8)
    c.showPage()
    c.save()
    data = buf.getvalue()
    img = render_page_image(data, 1, dpi)
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        text = pdf.pages[0].extract_text(**EXTRACT_KW) or ""
    return img, text


# --------------------------------------------------------------------------------------
# Official forms
# --------------------------------------------------------------------------------------

def _open_reader(path: str | os.PathLike) -> PdfReader:
    r = PdfReader(str(path))
    if r.is_encrypted:
        r.decrypt("")
    return r


def _full_field_name(annot: DictionaryObject) -> str:
    parts = []
    node = annot
    seen = 0
    while node is not None and seen < 20:
        t = node.get("/T")
        if t is not None:
            parts.append(str(t))
        parent = node.get("/Parent")
        node = parent.get_object() if parent is not None else None
        seen += 1
    return ".".join(reversed(parts))


def _inherited(annot: DictionaryObject, key: str) -> Any:
    node, seen = annot, 0
    while node is not None and seen < 20:
        if key in node:
            return node[key]
        parent = node.get("/Parent")
        node = parent.get_object() if parent is not None else None
        seen += 1
    return None


def form_fields(blank_pdf: str | os.PathLike) -> list[dict]:
    """List AcroForm widgets: name (full dotted), short, page (1-based), rect (x0,y0,x1,y1 in
    page coordinates relative to the visible page's lower-left corner, the frame used by
    overlay_on_official_form), type (Tx/Btn/Ch/Sig), multiline, comb,
    max_len, on_states (checkbox/radio export values), tooltip."""
    r = _open_reader(blank_pdf)
    out = []
    for pi, page in enumerate(r.pages, start=1):
        vb = page.cropbox
        llx, lly = float(vb.left), float(vb.bottom)
        for a in page.get("/Annots") or []:
            a = a.get_object()
            if a.get("/Subtype") != "/Widget":
                continue
            rect = [float(v) for v in a.get("/Rect", [0, 0, 0, 0])]
            x0, x1 = sorted((rect[0], rect[2]))
            y0, y1 = sorted((rect[1], rect[3]))
            ft = _inherited(a, "/FT")
            ff = int(_inherited(a, "/Ff") or 0)
            ml = _inherited(a, "/MaxLen")
            on_states = []
            ap = a.get("/AP")
            if ap is not None:
                n = ap.get_object().get("/N")
                if n is not None:
                    n = n.get_object()
                    if isinstance(n, DictionaryObject) and not isinstance(n, StreamObject):
                        on_states = [k for k in n.keys() if k != "/Off"]
            tu = _inherited(a, "/TU")
            out.append({
                "name": _full_field_name(a),
                "short": str(a.get("/T") or (a.get("/Parent").get_object().get("/T") if a.get("/Parent") else "")),
                "page": pi,
                "rect": (round(x0 - llx, 2), round(y0 - lly, 2), round(x1 - llx, 2), round(y1 - lly, 2)),
                "type": str(ft)[1:] if ft else None,
                "multiline": bool(ff & (1 << 12)),
                "comb": bool(ff & (1 << 24)),
                "max_len": int(ml) if ml is not None else None,
                "on_states": [s[1:] for s in on_states],
                "tooltip": str(tu) if tu is not None else None,
            })
    return out


def form_words(pdf: str | os.PathLike, page: int = 1) -> list[dict]:
    """Printed words on a page with PDF coordinates (origin bottom-left of the MediaBox):
    dicts with text, x0, x1, bottom (y of the word's bottom edge), top (y of its top edge)."""
    with pdfplumber.open(str(pdf)) as doc:
        p = doc.pages[page - 1]
        H = float(p.height)
        words = p.extract_words(**EXTRACT_KW)
        return [{"text": w["text"], "x0": round(w["x0"], 2), "x1": round(w["x1"], 2),
                 "bottom": round(H - w["bottom"], 2), "top": round(H - w["top"], 2)} for w in words]


def find_text(pdf: str | os.PathLike, needle: str, page: int = 1) -> list[dict]:
    """Locate a printed phrase (case-insensitive, may span words on one line) on a page.

    Returns dicts with x0, x1, bottom, top in PDF coordinates, handy for placing overlay
    values relative to printed labels: e.g. x = hit["x1"] + 6, y = hit["bottom"] + 1.
    """
    words = form_words(pdf, page)
    target = normalize(needle).split(" ")
    hits = []
    for i in range(len(words)):
        seq = words[i:i + len(target)]
        if len(seq) < len(target):
            break
        if [normalize(w["text"]) for w in seq] == target or (
                len(target) == 1 and target[0] in normalize(words[i]["text"])):
            hits.append({"text": " ".join(w["text"] for w in seq),
                         "x0": seq[0]["x0"], "x1": seq[-1]["x1"],
                         "bottom": min(w["bottom"] for w in seq), "top": max(w["top"] for w in seq)})
    return hits


def _flatten_widgets(writer: PdfWriter, page) -> int:
    """Paint each visible widget's normal appearance into the page content (in place)."""
    annots = page.get("/Annots")
    if not annots:
        return 0
    # copy (not mutate) Resources and XObject dicts: they may be shared between pages
    res_src = page.get("/Resources")
    res = DictionaryObject()
    if res_src is not None:
        res.update(res_src.get_object())
    xo = DictionaryObject()
    if res.get("/XObject") is not None:
        xo.update(res["/XObject"].get_object())
    res[NameObject("/XObject")] = xo
    page[NameObject("/Resources")] = res
    ops: list[str] = []
    k = 0
    for a in annots.get_object():
        a = a.get_object()
        if a.get("/Subtype") != "/Widget":
            continue
        flags = int(a.get("/F", 0))
        if flags & 2 or flags & 32:
            continue
        rect = [float(v) for v in a.get("/Rect", [0, 0, 0, 0])]
        rx0, rx1 = sorted((rect[0], rect[2]))
        ry0, ry1 = sorted((rect[1], rect[3]))
        if rx1 - rx0 <= 0 or ry1 - ry0 <= 0:
            continue
        ap = a.get("/AP")
        n = None
        if ap is not None:
            n = ap.get_object().get("/N")
            if n is not None:
                n = n.get_object()
                if isinstance(n, DictionaryObject) and not isinstance(n, StreamObject):
                    state = a.get("/AS")
                    n = n.get(state) if state is not None and state in n else n.get("/Off")
                    n = n.get_object() if n is not None else None
        if isinstance(n, StreamObject):
            bbox = [float(v) for v in n.get("/BBox", [0, 0, rx1 - rx0, ry1 - ry0])]
            m = [float(v) for v in n.get("/Matrix", [1, 0, 0, 1, 0, 0])]
            pts = [(bbox[0], bbox[1]), (bbox[2], bbox[1]), (bbox[0], bbox[3]), (bbox[2], bbox[3])]
            tp = [(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]) for x, y in pts]
            bx0, bx1 = min(p[0] for p in tp), max(p[0] for p in tp)
            by0, by1 = min(p[1] for p in tp), max(p[1] for p in tp)
            if bx1 - bx0 <= 0 or by1 - by0 <= 0:
                continue
            sx, sy = (rx1 - rx0) / (bx1 - bx0), (ry1 - ry0) / (by1 - by0)
            name = f"/DgW{k}"
            k += 1
            if n.get("/Subtype") is None:
                n[NameObject("/Subtype")] = NameObject("/Form")
            ref = n.indirect_reference or writer._add_object(n)
            xo[NameObject(name)] = ref
            ops.append(f"q {sx:.6f} 0 0 {sy:.6f} {rx0 - sx * bx0:.4f} {ry0 - sy * by0:.4f} cm {name} Do Q")
        else:
            mk = a.get("/MK")
            mk = mk.get_object() if mk is not None else None
            bc = mk.get("/BC") if mk is not None else None
            if bc and len(bc) == 3:
                bs = a.get("/BS")
                bw = float(bs.get_object().get("/W", 1)) if bs is not None else 1.0
                r_, g_, b_ = (float(v) for v in bc)
                ops.append(f"q {r_:.3f} {g_:.3f} {b_:.3f} RG {bw:.2f} w {rx0 + bw / 2:.3f} {ry0 + bw / 2:.3f} "
                           f"{rx1 - rx0 - bw:.3f} {ry1 - ry0 - bw:.3f} re S Q")
    if ops:
        contents = page.get_contents()
        old = contents.get_data() if contents is not None else b""
        cs = ContentStream(None, writer)
        cs.set_data(b"q\n" + old + b"\nQ\n" + "\n".join(ops).encode("latin-1") + b"\n")
        page.replace_contents(cs)
    return len(ops)


def _overlay_text_item(c: rl_canvas.Canvas, item: dict, fields: dict[str, dict]) -> None:
    fname = font(item.get("font", "Helvetica"))
    size = float(item.get("size", 9))
    color = to_color(item.get("color"), colors.black)
    dx, dy = float(item.get("dx", 0)), float(item.get("dy", 0))
    field = None
    if "field" in item:
        key = item["field"]
        field = fields.get(key)
        if field is None:
            matches = [f for n, f in fields.items() if n.endswith("." + key) or f["short"] == key]
            if not matches:
                raise KeyError(f"form field {key!r} not found on page; known: {sorted(fields)[:12]}...")
            field = matches[0]
    c.saveState()
    c.setFillColor(color)
    c.setStrokeColor(color)

    if item.get("check") is not None and "text" not in item:
        if not item["check"]:
            c.restoreState()
            return
        if field:
            x0, y0, x1, y1 = field["rect"]
            size = float(item.get("size", min(10.0, (y1 - y0) * 0.95)))
            cx, cy = (x0 + x1) / 2 + dx, (y0 + y1) / 2 + dy
        else:
            cx, cy = float(item["x"]) + dx, float(item["y"]) + dy
        if item.get("style", "x") == "tick":
            draw_checkbox(c, cx - size * 0.46, cy - size * 0.33, True, font_name="Helvetica",
                          font_size=size, mark="check", marker="invisible", color=color)
        else:
            c.setFont("Helvetica-Bold", size)
            c.drawCentredString(cx, cy - size * 0.35, "X")
        c.restoreState()
        return

    if "image" in item:
        img = item["image"]
        c.drawImage(_image_reader(img), float(item["x"]) + dx, float(item["y"]) + dy,
                    width=float(item["w"]), height=float(item.get("h", 0)) or None, mask="auto",
                    preserveAspectRatio=True)
        c.restoreState()
        return

    if "rect" in item:
        x, y, w, h = (float(v) for v in item["rect"])
        c.setFillColor(to_color(item.get("fill"), colors.white))
        c.rect(x, y, w, h, stroke=0, fill=1)
        c.restoreState()
        return

    if "signature" in item:
        img = handwriting_image(item["signature"], font=item.get("font", "Script"), px=72,
                                color=item.get("color", INK_BLUE))
        if field:
            x0, y0, x1, y1 = field["rect"]
            h = min(item.get("h", y1 - y0 + 6), 26)
            x, y = x0 + 2 + dx, y0 + dy
        else:
            h = float(item.get("h", 22))
            x, y = float(item["x"]) + dx, float(item["y"]) + dy
        w = h * img.width / img.height
        c.drawImage(_image_reader(img), x, y, width=w, height=h, mask="auto")
        c.restoreState()
        return

    text = item.get("text", item.get("wrap"))
    lines = item.get("lines")
    if field:
        x0, y0, x1, y1 = field["rect"]
        fw, fh = x1 - x0, y1 - y0
        if "size" not in item:
            size = max(5.0, min(9.0, fh * 0.68)) if not field["multiline"] else 8.5
        if field["comb"] and field["max_len"] and text is not None and len(str(text)) <= field["max_len"]:
            cell = fw / field["max_len"]
            c.setFont(fname, size)
            for i, ch in enumerate(str(text)):
                c.drawCentredString(x0 + cell * (i + 0.5) + dx, y0 + (fh - size * 0.7) / 2 + dy, ch)
            c.restoreState()
            return
        if field["multiline"] or "wrap" in item or lines:
            draw_wrapped(c, "\n".join(lines) if lines else str(text), x0 + 2 + dx, y1 - size - 1 + dy,
                         fw - 4, fname, size, item.get("leading"), color)
            c.restoreState()
            return
        x = x0 + 2 + dx
        y = y0 + (fh - size * 0.7) / 2 + dy
        max_w = item.get("max_width", fw - 4)
        align = item.get("align", "left")
        if align == "center":
            x = (x0 + x1) / 2 + dx
        elif align == "right":
            x = x1 - 2 + dx
    else:
        x, y = float(item["x"]) + dx, float(item["y"]) + dy
        max_w = item.get("max_width")
        align = item.get("align", "left")
        if "wrap" in item or lines:
            draw_wrapped(c, "\n".join(lines) if lines else str(text), x, y,
                         float(item.get("width", 300)), fname, size, item.get("leading"), color, align)
            c.restoreState()
            return
    s = "" if text is None else str(text)
    if max_w:
        while size > 4.5 and pdfmetrics.stringWidth(s, fname, size) > float(max_w):
            size -= 0.25
    c.setFont(fname, size)
    if align == "center":
        c.drawCentredString(x, y, s)
    elif align == "right":
        c.drawRightString(x, y, s)
    else:
        c.drawString(x, y, s)
    c.restoreState()


def overlay_on_official_form(blank_pdf_path: str | os.PathLike,
                             page_overlays: dict[int, Sequence[Any]] | Sequence[Sequence[Any]],
                             out_path: str | os.PathLike, *, banner: bool = True,
                             banner_position: str = "top", banner_room: float = 12.0,
                             flatten_widgets: bool = True, keep_pages: Sequence[int] | None = None,
                             title: str | None = None, author: str | None = None,
                             document_date: str | None = None, watermark: bool = False) -> int:
    """Fill an official blank form by drawing values INTO the page content, then flatten.

    page_overlays: {page_number (1-based): [item, ...]} or a list aligned with pages.
    Coordinates are PDF points from the bottom-left of the page as printed (MediaBox
    origin), i.e. the same frame as ``form_fields()`` rects and ``form_words()``.
    Item forms (all accept "dx"/"dy" nudges and "color"; fonts may be logical names such
    as "Handwriting"):
        {"x", "y", "text", "size"=9, "font"="Helvetica", "align", "max_width"}
        {"field": "Patient Name", "text": "..."}      position from the AcroForm widget rect
                                                      (comb fields are spaced per box)
        {"x", "y", "wrap": "long text", "width", "size", "leading"}   or "lines": [...]
        {"x", "y", "check": True} / {"field": "Yes", "check": True}  draws a bold "X"
             (style="tick" draws a vector tick plus an invisible "[X]" marker)
        {"x", "y", "signature": "J. Doe", "h": 22}    handwriting IMAGE (not extractable)
        {"x", "y", "w", "h", "image": PIL.Image|path}
        {"rect": [x, y, w, h], "fill": "#FFFFFF"}     (cover-up; use sparingly)
        callable(c, page_w, page_h)                   custom reportlab drawing
    The widgets' printed appearance is painted into the page (flatten_widgets) and every
    annotation plus the AcroForm/XFA dictionary is removed, so all values live in page
    content and are text-extractable. With banner=True the content is scaled down by
    ``banner_room`` points (about 1.5 %) to free a strip for the synthetic banner at the top
    (or bottom), so the banner never covers form text. Returns the output page count.
    """
    reader = _open_reader(blank_pdf_path)
    root = reader.trailer["/Root"].get_object()
    acro = root.get("/AcroForm")
    if acro is not None and "/XFA" in acro.get_object():
        first_text = (reader.pages[0].extract_text() or "").lower()
        if "please wait" in first_text or "adobe reader" in first_text and len(first_text) < 600:
            raise ValueError(f"{blank_pdf_path} looks like an XFA-only dynamic form; pick a static (AcroForm or flat) PDF")
    n_pages = len(reader.pages)
    if isinstance(page_overlays, dict):
        overlays = {int(k): list(v) for k, v in page_overlays.items()}
    else:
        overlays = {i + 1: list(v) for i, v in enumerate(page_overlays)}
    keep = list(keep_pages) if keep_pages else list(range(1, n_pages + 1))
    all_fields = form_fields(blank_pdf_path) if any(
        isinstance(it, dict) and "field" in it for items in overlays.values() for it in items) else []

    writer = PdfWriter()
    for pno in keep:
        src = reader.pages[pno - 1]
        uses_fields = any(isinstance(it, dict) and "field" in it for it in overlays.get(pno, []))
        if src.rotation and uses_fields:
            raise ValueError("field-anchored overlays are not supported on rotated pages; use x/y items")
        wpage = writer.add_page(src)
        if flatten_widgets:
            _flatten_widgets(writer, wpage)
        if "/Annots" in wpage:
            del wpage[NameObject("/Annots")]
        if wpage.rotation:
            wpage.transfer_rotation_to_content()
        vb = wpage.cropbox  # visible page (defaults to the MediaBox)
        llx, lly = float(vb.left), float(vb.bottom)
        w, h = float(vb.width), float(vb.height)
        if llx or lly:
            wpage.add_transformation(Transformation().translate(-llx, -lly))
        wpage[NameObject("/MediaBox")] = RectangleObject([0, 0, w, h])
        wpage[NameObject("/CropBox")] = RectangleObject([0, 0, w, h])
        for box in ("/BleedBox", "/TrimBox", "/ArtBox"):
            if box in wpage:
                del wpage[NameObject(box)]

        items = overlays.get(pno, [])
        if items:
            fields = {f["name"]: f for f in all_fields if f["page"] == pno}
            buf = io.BytesIO()
            c = rl_canvas.Canvas(buf, pagesize=(w, h), invariant=1)
            for it in items:
                if callable(it):
                    it(c, w, h)
                else:
                    _overlay_text_item(c, it, fields)
            c.showPage()
            c.save()
            wpage.merge_page(PdfReader(io.BytesIO(buf.getvalue())).pages[0])
        if banner:
            if banner_room > 0:
                s = (h - banner_room) / h
                ty = banner_room if banner_position == "bottom" else 0.0
                wpage.add_transformation(Transformation().scale(s, s).translate((w - w * s) / 2, ty))
            buf = io.BytesIO()
            c = rl_canvas.Canvas(buf, pagesize=(w, h), invariant=1)
            if watermark:
                draw_watermark(c, w, h)
            if banner_position == "bottom":
                draw_banner(c, w, h, y=max(3.0, banner_room / 2 - 2.5), size=7)
            else:
                draw_banner(c, w, h, y=h - max(8.0, banner_room - 3.5), size=7)
            c.showPage()
            c.save()
            wpage.merge_page(PdfReader(io.BytesIO(buf.getvalue())).pages[0])
        wpage.compress_content_streams()

    if "/AcroForm" in writer._root_object:
        del writer._root_object[NameObject("/AcroForm")]
    meta = {"/Title": title or Path(out_path).stem, "/Creator": "Synthetic demonstration generator",
            "/Producer": "docgen overlay (pypdf)", "/Keywords": "synthetic, demonstration, fictional",
            "/SyntheticSourceForm": Path(blank_pdf_path).name}
    if author:
        meta["/Author"] = author
    ds = _pdf_date_string(document_date)
    if ds:
        meta["/CreationDate"] = ds
        meta["/ModDate"] = ds
    writer.add_metadata(meta)
    writer.compress_identical_objects(remove_duplicates=True, remove_unreferenced=True)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "wb") as fh:
        writer.write(fh)
    return len(keep)


# --------------------------------------------------------------------------------------
# Scans
# --------------------------------------------------------------------------------------

def _struct_time(document_date: str | None) -> time.struct_time:
    d = _dt.date.fromisoformat(document_date) if document_date else _dt.date(2026, 1, 1)
    return time.struct_time((d.year, d.month, d.day, 14, 5, 0, 0, 1, 0))


def scanify(in_pdf: str | os.PathLike, out_pdf: str | os.PathLike, seed: int, dpi: int = 150, *,
            style: str = "scan", max_rotation: float = 1.5, paper_tone: tuple[int, int, int] = (244, 241, 233),
            noise: float = 5.0, blur: float = 0.55, jpeg_quality: int = 70, speckles: int = 40,
            title: str | None = None, author: str | None = None,
            document_date: str | None = None) -> list[str]:
    """Turn a rendered PDF into an IMAGE-ONLY "scanned" PDF (no text layer).

    style: "scan" (warm grey-ish paper, gentle noise/blur), "photocopy" (higher contrast,
    toner speckle, darker edges) or "fax" (1-bit, coarse vertical resolution).
    Each page gets a small deterministic rotation (|angle| <= max_rotation <= 1.5 deg) and
    offset. Same seed -> byte-identical output.

    Returns the text extracted from ``in_pdf`` page by page: a ready ground-truth
    transcription for the manifest ``page_text`` (add anything drawn as images, such as
    signatures, by hand if you quote it).
    """
    max_rotation = min(abs(max_rotation), 1.5)
    texts = extract_page_texts(in_pdf)
    doc = pdfium.PdfDocument(str(in_pdf))
    pages: list[Image.Image] = []
    try:
        for i in range(len(doc)):
            rng = np.random.default_rng([int(seed), i])
            pg = doc[i]
            pw, ph = pg.get_size()
            img = pg.render(scale=dpi / 72.0).to_pil().convert("L")
            pg.close()
            target = (int(round(pw * dpi / 72.0)), int(round(ph * dpi / 72.0)))
            if img.size != target:  # keep the page size exact (pdfium may round up a pixel)
                img = img.resize(target, Image.Resampling.BICUBIC)
            W, H = img.size
            angle = float(rng.uniform(0.25, max_rotation)) * (1 if rng.random() < 0.5 else -1) if max_rotation > 0.25 else 0.0
            off = (int(rng.integers(-W // 120, W // 120 + 1)), int(rng.integers(-H // 150, H // 150 + 1)))
            img = img.rotate(angle, resample=Image.Resampling.BICUBIC, expand=False, fillcolor=255, translate=off)
            a = np.asarray(img, dtype=np.float32) / 255.0
            yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
            if style == "fax":
                small = img.resize((W, H // 2), Image.Resampling.BILINEAR)
                a = np.asarray(small.resize((W, H), Image.Resampling.NEAREST), dtype=np.float32) / 255.0
                a = a + rng.normal(0, 0.08, a.shape).astype(np.float32)
                bw = (a > 0.58).astype(np.uint8) * 255
                # sparse fax line noise
                for _ in range(int(rng.integers(2, 6))):
                    row = int(rng.integers(0, H))
                    bw[row:row + 1, :] = np.where(rng.random(W) < 0.15, 0, bw[row:row + 1, :])
                pages.append(Image.fromarray(bw, "L").convert("1"))
                continue
            contrast = 1.18 if style == "photocopy" else 1.05
            a = np.clip((a - 0.5) * contrast + 0.5 + (0.02 if style == "scan" else 0.0), 0, 1)
            ink = 0.12 if style == "scan" else 0.07
            illum = 1.0 - 0.035 * ((xx / W - 0.5) * float(rng.uniform(-1, 1)) + (yy / H - 0.5) * float(rng.uniform(-1, 1)))
            if style == "photocopy":
                edge = np.minimum.reduce([xx / W, (W - xx) / W, yy / H, (H - yy) / H])
                illum = illum - 0.10 * np.clip(0.06 - edge, 0, None) / 0.06
            lum = (ink + (1 - ink) * a) * illum
            lum = lum + rng.normal(0, noise / 255.0, lum.shape).astype(np.float32)
            if speckles:
                n = int(speckles * (2.5 if style == "photocopy" else 1))
                ys = rng.integers(0, H, n)
                xs = rng.integers(0, W, n)
                rs = rng.integers(1, 3, n)
                for y0, x0, r0 in zip(ys, xs, rs):
                    lum[max(0, y0 - r0 // 2):y0 + r0, max(0, x0 - r0 // 2):x0 + r0] *= float(rng.uniform(0.35, 0.8))
            lum = np.clip(lum, 0, 1)
            gray = Image.fromarray((lum * 255).astype(np.uint8), "L")
            if blur:
                gray = gray.filter(ImageFilter.GaussianBlur(radius=blur * dpi / 150.0))
            g = np.asarray(gray, dtype=np.float32) / 255.0
            tone = np.array(paper_tone, dtype=np.float32) / 255.0
            rgb = np.stack([g * tone[0], g * tone[1], g * tone[2]], axis=-1)
            # dark ink stays neutral: blend toward plain grey where the page is dark
            rgb = rgb * g[..., None] + np.repeat(g[..., None], 3, axis=-1) * (1 - g[..., None]) * 0.92
            pages.append(Image.fromarray(np.clip(rgb * 255, 0, 255).astype(np.uint8), "RGB"))
    finally:
        doc.close()
    Path(out_pdf).parent.mkdir(parents=True, exist_ok=True)
    st = _struct_time(document_date)
    extra = {} if style == "fax" else {"quality": jpeg_quality}
    pages[0].save(str(out_pdf), "PDF", save_all=True, append_images=pages[1:], resolution=float(dpi),
                  **extra, title=title or Path(out_pdf).stem, author=author or "",
                  creator="Synthetic demonstration scanner", producer="docgen scanify",
                  subject="Synthetic demonstration record", keywords="synthetic, demonstration, fictional",
                  creationDate=st, modDate=st)
    return texts


# --------------------------------------------------------------------------------------
# Phone photos
# --------------------------------------------------------------------------------------

def _perspective_coeffs(dst: Sequence[tuple[float, float]], src: Sequence[tuple[float, float]]) -> list[float]:
    """Coefficients for PIL PERSPECTIVE mapping output points ``dst`` to input points ``src``."""
    A, B = [], []
    for (x, y), (X, Y) in zip(dst, src):
        A.append([x, y, 1, 0, 0, 0, -X * x, -X * y])
        B.append(X)
        A.append([0, 0, 0, x, y, 1, -Y * x, -Y * y])
        B.append(Y)
    return np.linalg.solve(np.array(A, dtype=float), np.array(B, dtype=float)).tolist()


def _background(kind: str | tuple, size: tuple[int, int], rng: np.random.Generator) -> Image.Image:
    W, H = size
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    if isinstance(kind, tuple):
        base = np.ones((H, W, 3), np.float32) * (np.array(kind, np.float32) / 255.0)
    elif kind == "wood":
        # planks with streaky grain: noise stretched along x, plus slow waves and plank seams
        streak = rng.normal(0, 1, (H // 2 + 1, max(4, W // 90))).astype(np.float32)
        streak = np.asarray(Image.fromarray(((streak * 40) + 128).clip(0, 255).astype(np.uint8)).resize(
            (W, H), Image.Resampling.BICUBIC), np.float32) / 255.0 - 0.5
        warp = np.sin(xx / W * float(rng.uniform(2, 4)) + float(rng.uniform(0, 6))) * H * 0.01
        rings = np.sin((yy + warp) / H * float(rng.uniform(140, 220))) * 0.5 + 0.5
        plank = max(1, H // int(rng.integers(4, 7)))
        seam = ((yy.astype(np.int32) % plank) < 3).astype(np.float32)
        v = 0.86 + 0.30 * streak + 0.06 * rings - 0.35 * seam
        col = np.array([0.66, 0.47, 0.30], np.float32)
        base = v[..., None] * col
    elif kind == "tablecloth":
        weave = (np.sin(xx * 0.9) * np.sin(yy * 0.9)) * 0.015
        base = (0.93 + weave)[..., None] * np.array([0.97, 0.96, 0.93], np.float32)
    else:  # "counter" speckled stone
        n = rng.normal(0, 1, (H // 4 + 1, W // 4 + 1)).astype(np.float32)
        n = np.asarray(Image.fromarray(((n * 30) + 128).clip(0, 255).astype(np.uint8)).resize(
            (W, H), Image.Resampling.BICUBIC), np.float32) / 255.0 - 0.5
        speck = (rng.random((H, W)) < 0.01).astype(np.float32) * -0.25
        v = 0.78 + 0.18 * n + speck
        base = v[..., None] * np.array([0.86, 0.85, 0.82], np.float32)
    return Image.fromarray((np.clip(base, 0, 1) * 255).astype(np.uint8), "RGB")


def _cylinder_warp(img: Image.Image, curvature: float) -> Image.Image:
    """Make a flat label look wrapped around a bottle (curvature 0..0.9)."""
    if curvature <= 0:
        return img
    a = np.asarray(img.convert("RGBA"))
    H, W = a.shape[:2]
    alpha = min(0.95, curvature) * math.pi / 2
    u = np.linspace(-1, 1, W)
    phi = np.arcsin(np.clip(u * math.sin(alpha), -1, 1))
    t = phi / alpha
    src_x = np.clip(((t + 1) / 2 * (W - 1)).round().astype(int), 0, W - 1)
    out = a[:, src_x].astype(np.float32)
    shade = (0.72 + 0.28 * np.cos(phi) ** 0.8)[None, :, None]
    out[..., :3] *= shade
    return Image.fromarray(out.clip(0, 255).astype(np.uint8), "RGBA")


def photo_from_images(images: Sequence[Any], out_path: str | os.PathLike, seed: int, *,
                      canvas_size: tuple[int, int] = (1536, 2048), background: str | tuple = "counter",
                      layout: str = "row", fill: float = 0.8, rotation: float = 3.0,
                      perspective: float = 0.05, curvature: float | Sequence[float] = 0.0,
                      lighting: float = 0.22, blur: float = 0.7, noise: float = 4.0,
                      shadow: bool = True, warm: float = 0.04, jpeg_quality: int = 86) -> Path:
    """Compose a JPEG that looks like a phone photo of one or more labels/cards.

    images: PIL images, image paths, or (image, text) tuples as returned by render_label.
    layout: "row" (side by side) or "column" (stacked). curvature (0..0.9, per image or
    one value) wraps a label around a bottle. Perspective tilt, uneven lighting, warm
    white balance, blur and sensor noise are applied; output is deterministic per seed.
    The JPEG has no text layer: the manifest page_text must be the transcription (use the
    text returned by render_label) and must include the banner printed on the label.
    """
    rng = np.random.default_rng(int(seed))
    W, H = canvas_size
    scene = _background(background, (W, H), rng).convert("RGBA")
    imgs: list[Image.Image] = []
    for it in images:
        if isinstance(it, tuple):
            it = it[0]
        im = it if isinstance(it, Image.Image) else Image.open(it)
        imgs.append(im.convert("RGBA"))
    curv = list(curvature) if isinstance(curvature, (list, tuple)) else [float(curvature)] * len(imgs)
    imgs = [_cylinder_warp(im, cv) for im, cv in zip(imgs, curv)]
    gap = int(W * 0.04)
    if layout == "column":
        tot_w = max(i.width for i in imgs)
        tot_h = sum(i.height for i in imgs) + gap * (len(imgs) - 1)
    else:
        tot_w = sum(i.width for i in imgs) + gap * (len(imgs) - 1)
        tot_h = max(i.height for i in imgs)
    scale = min(W * fill / tot_w, H * fill / tot_h)
    imgs = [i.resize((max(1, int(i.width * scale)), max(1, int(i.height * scale))), Image.Resampling.LANCZOS)
            for i in imgs]
    if layout == "column":
        tot_h = sum(i.height for i in imgs) + gap * (len(imgs) - 1)
        cursor = (H - tot_h) // 2
    else:
        tot_w = sum(i.width for i in imgs) + gap * (len(imgs) - 1)
        cursor = (W - tot_w) // 2
    for im in imgs:
        ang = float(rng.uniform(-rotation, rotation))
        rot = im.rotate(ang, resample=Image.Resampling.BICUBIC, expand=True)
        if layout == "column":
            x, y = (W - rot.width) // 2 + int(rng.integers(-W // 60, W // 60 + 1)), cursor - (rot.height - im.height) // 2
            cursor += im.height + gap
        else:
            x, y = cursor - (rot.width - im.width) // 2, (H - rot.height) // 2 + int(rng.integers(-H // 60, H // 60 + 1))
            cursor += im.width + gap
        if shadow:
            sh_alpha = rot.getchannel("A").point(lambda v: int(v * 0.45))
            sh = Image.new("RGBA", rot.size, (0, 0, 0, 0))
            sh.putalpha(sh_alpha)
            sh = sh.filter(ImageFilter.GaussianBlur(max(2, W // 160)))
            scene.alpha_composite(sh, (max(0, x + W // 110), max(0, y + W // 90)))
        scene.alpha_composite(rot, (max(0, x), max(0, y)))
    scene = scene.convert("RGB")
    # perspective: push output corners outward by random amounts so the frame stays filled
    p = perspective
    def jit():
        return float(rng.uniform(0.0, p)) * W
    dst = [(-jit(), -jit()), (W + jit(), -jit()), (W + jit(), H + jit()), (-jit(), H + jit())]
    src = [(0, 0), (W, 0), (W, H), (0, H)]
    coeffs = _perspective_coeffs(dst, src)
    scene = scene.transform((W, H), Image.Transform.PERSPECTIVE, coeffs, Image.Resampling.BICUBIC)
    a = np.asarray(scene, np.float32) / 255.0
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    theta = float(rng.uniform(0, 2 * math.pi))
    grad = ((xx / W - 0.5) * math.cos(theta) + (yy / H - 0.5) * math.sin(theta))
    r2 = ((xx / W - 0.5) ** 2 + (yy / H - 0.5) ** 2) / 0.5
    light = 1.0 - lighting * (grad + 0.5) * 0.6 - 0.18 * r2
    a = a * light[..., None]
    a = a * np.array([1 + warm, 1.0, 1 - warm * 1.5], np.float32)
    out = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGB")
    if blur:
        out = out.filter(ImageFilter.GaussianBlur(blur))
    a = np.asarray(out, np.float32)
    a = a + rng.normal(0, noise, a.shape).astype(np.float32) + rng.normal(0, noise * 0.6, a.shape[:2]).astype(np.float32)[..., None]
    out = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), "RGB")
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out.save(out_path, "JPEG", quality=jpeg_quality, optimize=False)
    return out_path


# --------------------------------------------------------------------------------------
# Text extraction and normalisation
# --------------------------------------------------------------------------------------

def extract_page_texts(pdf_path: str | os.PathLike) -> list[str]:
    """Extract each page's text with pdfplumber (line breaks and spacing as pdfplumber
    returns them; nothing collapsed). This is the canonical extractor for manifests."""
    with pdfplumber.open(str(pdf_path)) as pdf:
        return [(p.extract_text(**EXTRACT_KW) or "") for p in pdf.pages]


_CHAR_MAP = {}
for _c in "\u2018\u2019\u201a\u201b\u2032\u00b4\u0060":
    _CHAR_MAP[ord(_c)] = "'"
for _c in "\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb":
    _CHAR_MAP[ord(_c)] = '"'
for _c in "\u2010\u2011\u2012\u2013\u2014\u2015\u2212\ufe58\ufe63\uff0d":
    _CHAR_MAP[ord(_c)] = "-"
for _c in "\u00a0\u2007\u202f\u2009\u200a\u2002\u2003\u3000":
    _CHAR_MAP[ord(_c)] = " "
for _c in "\u00ad\u200b\u200c\u200d\ufeff":
    _CHAR_MAP[ord(_c)] = None
_WS_RE = re.compile(r"\s+")


def normalize(text: str) -> str:
    """Normalise text for quote matching: NFKC, unify quotes and dashes, drop soft hyphens
    and zero-width characters, collapse all whitespace to single spaces, strip, casefold."""
    t = unicodedata.normalize("NFKC", text or "")
    t = t.translate(_CHAR_MAP)
    return _WS_RE.sub(" ", t).strip().casefold()


def locate_quote(page_texts: Sequence[str], quote: str) -> list[int]:
    """1-based page numbers whose normalised text contains the normalised quote."""
    q = normalize(quote)
    return [i for i, t in enumerate(page_texts, start=1) if q and q in normalize(t)]


# --------------------------------------------------------------------------------------
# Manifests
# --------------------------------------------------------------------------------------

def fact(fact_id: str, entity: str, quote: str, page: int | None = None,
         fields: dict | None = None, **more_fields: Any) -> dict:
    """Build a manifest fact. ``page=None`` lets make_manifest locate the quote.

    fields: structured values for this fact AS STATED IN THIS DOCUMENT (pass a dict or
    keyword arguments).
    """
    f = dict(fields or {})
    f.update(more_fields)
    return {"fact_id": fact_id, "entity": entity, "page": page, "quote": quote, "fields": f}


def _media_type(path: Path) -> str:
    mt = MEDIA_TYPES.get(path.suffix.lower())
    if not mt:
        raise ValueError(f"unknown media type for {path.name}")
    return mt


def _docx_text(path: Path) -> str:
    import docx  # python-docx
    d = docx.Document(str(path))
    parts: list[str] = []
    for sec in d.sections:
        for p in sec.header.paragraphs:
            parts.append(p.text)
    for p in d.paragraphs:
        parts.append(p.text)
    for t in d.tables:
        for row in t.rows:
            parts.append(" ".join(cell.text for cell in row.cells))
    for sec in d.sections:
        for p in sec.footer.paragraphs:
            parts.append(p.text)
    return "\n".join(parts)


def make_manifest(doc_id: str, *, path: str | os.PathLike, title: str, category: str,
                  document_date: str, author: str, facts: Sequence[dict], scanned: bool = False,
                  official_form: dict | None = None, page_text: Sequence[str] | None = None,
                  media_type: str | None = None, pages: int | None = None) -> dict:
    """Assemble a manifest dict in the contract's key order.

    Text PDFs: pages and page_text are extracted from the file (pass nothing).
    Scanned PDFs / images / docx: pass ``page_text`` (ground-truth transcription per page;
    scanify() and render_label() return ready-made transcriptions).
    Facts with page=None are located automatically (first page containing the quote);
    a fact whose quote is not found keeps page=None and verification reports it.
    """
    p = Path(path)
    mt = media_type or _media_type(p)
    if mt == "application/pdf":
        n = len(_open_reader(p).pages)
        if not scanned:
            page_text = extract_page_texts(p)
    elif mt.startswith("image/"):
        with Image.open(p) as im:
            n = getattr(im, "n_frames", 1)
    else:
        n = pages or (len(page_text) if page_text else 1)
    pages = pages or n
    if page_text is None:
        raise ValueError(f"{doc_id}: page_text (transcription) is required for scanned/image/docx documents")
    page_text = list(page_text)
    out_facts = []
    for f in facts:
        f = dict(f)
        if f.get("page") is None:
            hits = locate_quote(page_text, f["quote"])
            f["page"] = hits[0] if hits else None
        f.setdefault("fields", {})
        out_facts.append({"fact_id": f["fact_id"], "entity": f["entity"], "page": f["page"],
                          "quote": f["quote"], "fields": f["fields"]})
    return {
        "document_id": doc_id,
        "filename": p.name,
        "title": title,
        "category": category,
        "document_date": document_date,
        "author": author,
        "media_type": mt,
        "scanned": bool(scanned or mt.startswith("image/")),
        "pages": pages,
        "official_form": official_form,
        "facts": out_facts,
        "page_text": page_text,
    }


def write_manifest(doc_id: str, data: dict, manifest_dir: str | os.PathLike | None = None) -> Path:
    """Write ``<manifest_dir>/<doc_id>.json`` (default fixtures/maya/manifest) as UTF-8 JSON."""
    if data.get("document_id") != doc_id:
        raise ValueError(f"manifest document_id {data.get('document_id')!r} != {doc_id!r}")
    out = manifest_path(doc_id, manifest_dir)
    out.parent.mkdir(parents=True, exist_ok=True)
    ordered = {k: data[k] for k in MANIFEST_KEYS if k in data}
    ordered.update({k: v for k, v in data.items() if k not in ordered})
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(ordered, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    return out


# --------------------------------------------------------------------------------------
# Verification
# --------------------------------------------------------------------------------------

_PHONE_RE = re.compile(r"(?<![\w-])(?:\+?1[-.\s]?)?\(?(\d{3})\)?[-.\s]?(\d{3})[-.\s](\d{4})(?![\d])")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})")
_WWW_RE = re.compile(r"\b(?:https?://)?((?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|org|net|gov|edu|us|health|care|io))\b")
_SSN_RE = re.compile(r"(?<![\d-])(\d{3})-(\d{2})-(\d{4})(?![\d-])")
_NPI_RE = re.compile(r"\bNPI\b[^0-9\n]{0,6}(\d{10})")
_SAFE_DOMAINS = ("example.com", "example.org", "example.net")


def _domain_ok(domain: str) -> bool:
    d = domain.lower().rstrip(".")
    return any(d == s or d.endswith("." + s) for s in _SAFE_DOMAINS)


def _contact_issues(text: str) -> list[str]:
    issues = []
    for m in _PHONE_RE.finditer(text):
        exch, line = m.group(2), m.group(3)
        if exch != "555" or not (100 <= int(line) <= 199):
            issues.append(f"phone number {m.group(0).strip()!r} is outside 555-0100..555-0199")
    for m in _EMAIL_RE.finditer(text):
        if not _domain_ok(m.group(1)):
            issues.append(f"email {m.group(0)!r} is not on example.com/.org/.net")
    for m in _SSN_RE.finditer(text):
        if not (m.group(1) == "000" or m.group(1).startswith("9") or m.group(1) == "666"):
            issues.append(f"SSN-like number {m.group(0)!r}")
    return issues


def _soft_issues(text: str) -> list[str]:
    out = []
    for m in _WWW_RE.finditer(text):
        dom = m.group(1).lower()
        if "@" in text[max(0, m.start() - 1):m.start()]:
            continue
        if dom.startswith("www.") or m.group(0).lower().startswith("http"):
            if not (_domain_ok(dom) or dom.endswith(".gov")):
                out.append(f"web address {m.group(0)!r} is not on example.* (fictional) or .gov")
    for m in _NPI_RE.finditer(text):
        if m.group(1) != "0000000000":
            out.append(f"NPI {m.group(1)} is not the obviously fake 0000000000")
    return out


def _char_rotated(ch: dict, tol_deg: float = 5.0) -> bool:
    """True when a pdfplumber char is drawn at an angle (pdfminer's ``upright`` flag is
    still True for 45-degree text, so look at the text matrix instead)."""
    a, b = ch.get("matrix", (1, 0, 0, 1, 0, 0))[:2]
    ang = abs(math.degrees(math.atan2(float(b), float(a)))) % 180
    return min(ang, 180 - ang) > tol_deg or not ch.get("upright", True)


def _resolve(target: str | os.PathLike, manifest_dir: str | os.PathLike | None) -> Path:
    p = Path(target)
    if p.suffix.lower() == ".json" and p.exists():
        return p
    return manifest_path(str(target), manifest_dir)


def verify_manifest_detailed(target: str | os.PathLike, *, packet_dir: str | os.PathLike | None = None,
                             manifest_dir: str | os.PathLike | None = None,
                             canonical: dict | bool | None = None) -> tuple[list[str], list[str]]:
    """Verify one manifest and its document. Returns (problems, warnings).

    ``target`` is a doc_id (looked up in manifest_dir, default fixtures/maya/manifest) or a
    manifest path. The document is <packet_dir>/<filename>; packet_dir defaults to the
    ``packet`` folder next to the manifest's folder (fixtures/maya/packet).
    canonical: dict to check fact_ids against, None to load CANONICAL if present, False
    to skip the fact_id check.

    Problems (fail the build): missing/invalid keys, wrong page count, quotes not found
    on their stated page, quotes too long, missing banner on a page, AcroForm fields left in
    the output, large diagonal TEXT (watermarks must be images/vectors), text layer in a
    scanned PDF, stale page_text, phone numbers outside 555-0100..0199, emails off
    example.com/.org/.net, SSN-like numbers, fact_ids unknown to the canonical profile.
    Warnings: web addresses / NPIs that look real, no "(Synthetic)" marker on page 1, size.
    """
    problems: list[str] = []
    warnings: list[str] = []
    mpath = _resolve(target, manifest_dir)
    tag = mpath.stem
    if not mpath.exists():
        return [f"{tag}: manifest not found at {mpath}"], warnings
    try:
        m = json.loads(mpath.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return [f"{tag}: manifest is not valid JSON ({exc})"], warnings

    def P(msg: str) -> None:
        problems.append(f"{tag}: {msg}")

    def W(msg: str) -> None:
        warnings.append(f"{tag}: {msg}")

    missing = [k for k in MANIFEST_KEYS if k not in m]
    if missing:
        P(f"missing keys {missing}")
        return problems, warnings
    if m["document_id"] != mpath.stem:
        P(f"document_id {m['document_id']!r} does not match manifest file name {mpath.stem!r}")
    for k in ("filename", "title", "category", "author", "media_type"):
        if not isinstance(m[k], str) or not m[k].strip():
            P(f"{k} must be a non-empty string")
    try:
        _dt.date.fromisoformat(m["document_date"])
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", m["document_date"]):
            raise ValueError
    except Exception:  # noqa: BLE001
        P(f"document_date {m['document_date']!r} is not YYYY-MM-DD")
    if not isinstance(m["scanned"], bool):
        P("scanned must be a boolean")
    if not isinstance(m["pages"], int) or m["pages"] < 1:
        P("pages must be a positive integer")
        return problems, warnings
    of = m["official_form"]
    if of is not None:
        if not isinstance(of, dict) or not of.get("name") or not of.get("source_url"):
            P("official_form must be null or {name, source_url}")
        else:
            host = re.sub(r"^https?://", "", str(of["source_url"])).split("/")[0].lower()
            if not (host.endswith(".gov") or host == "gov"):
                P(f"official_form source_url host {host!r} is not a .gov domain")
    page_text = m["page_text"]
    if not isinstance(page_text, list) or not all(isinstance(t, str) for t in page_text):
        P("page_text must be a list of strings")
        return problems, warnings
    if len(page_text) != m["pages"]:
        P(f"page_text has {len(page_text)} entries but pages={m['pages']}")

    pdir = Path(packet_dir) if packet_dir else mpath.parent.parent / "packet"
    doc_path = pdir / m["filename"]
    if not doc_path.exists():
        P(f"document file not found: {doc_path}")
        return problems, warnings
    try:
        expected_mt = _media_type(doc_path)
        if expected_mt != m["media_type"]:
            P(f"media_type {m['media_type']!r} does not match file extension ({expected_mt})")
    except ValueError as exc:
        P(str(exc))
    size_mb = doc_path.stat().st_size / 1e6
    if size_mb > 8:
        W(f"file is large ({size_mb:.1f} MB)")

    is_pdf = m["media_type"] == "application/pdf"
    is_docx = m["media_type"].endswith("wordprocessingml.document")
    check_texts: list[str] = list(page_text)
    blank_text = ""
    if is_pdf:
        try:
            reader = _open_reader(doc_path)
        except Exception as exc:  # noqa: BLE001
            P(f"cannot open PDF ({exc})")
            return problems, warnings
        if len(reader.pages) != m["pages"]:
            P(f"PDF has {len(reader.pages)} pages but manifest says {m['pages']}")
        root = reader.trailer["/Root"].get_object()
        if "/AcroForm" in root:
            P("PDF still has an /AcroForm dictionary (flatten the form)")
        for i, pg in enumerate(reader.pages, start=1):
            for a in pg.get("/Annots") or []:
                if a.get_object().get("/Subtype") == "/Widget":
                    P(f"page {i} still has form widget annotations")
                    break
        src_form = (reader.metadata or {}).get("/SyntheticSourceForm") if reader.metadata else None
        if of is not None and src_form:
            blank = OFFICIAL_FORMS_DIR / str(src_form)
            if blank.exists():
                blank_text = "\n".join(extract_page_texts(blank))
        extracted = extract_page_texts(doc_path)
        if m["scanned"]:
            if any(t.strip() for t in extracted):
                P("scanned=true but the PDF has an extractable text layer")
        else:
            check_texts = extracted
            for i, (a, b) in enumerate(zip(extracted, page_text), start=1):
                if normalize(a) != normalize(b):
                    P(f"page_text for page {i} is stale (differs from what the extractor returns)")
            with pdfplumber.open(str(doc_path)) as pdf:
                for i, p in enumerate(pdf.pages, start=1):
                    big = [ch for ch in p.chars if float(ch.get("size", 0)) >= 24 and _char_rotated(ch)]
                    if big:
                        P(f"page {i} has large rotated TEXT ({''.join(ch['text'] for ch in big[:12])!r}); "
                          "draw watermarks as images or vector shapes")
    elif m["media_type"].startswith("image/"):
        try:
            with Image.open(doc_path) as im:
                n = getattr(im, "n_frames", 1)
            if n != m["pages"]:
                P(f"image has {n} frame(s) but pages={m['pages']}")
        except Exception as exc:  # noqa: BLE001
            P(f"cannot open image ({exc})")
    elif is_docx:
        full = normalize(_docx_text(doc_path))
        for f in m["facts"]:
            if isinstance(f, dict) and normalize(str(f.get("quote", ""))) not in full:
                P(f"fact {f.get('fact_id')}: quote not found in the .docx text")
        if normalize(BANNER_TEXT) not in full:
            P("the .docx does not contain the synthetic banner text")

    banner_n = normalize(BANNER_TEXT)
    for i, t in enumerate(check_texts, start=1):
        if banner_n not in normalize(t):
            P(f"page {i} is missing the banner {BANNER_TEXT!r}")
    if check_texts and of is None and "(synthetic)" not in normalize(check_texts[0]):
        W("page 1 has no '(Synthetic)' organisation label")

    # contact details: on official forms ignore what is printed on the blank form itself
    blank_n = normalize(blank_text)
    for i, t in enumerate(check_texts, start=1):
        for issue in _contact_issues(t):
            frag = re.search(r"'(.*)'", issue)
            if blank_n and frag and normalize(frag.group(1)) in blank_n:
                continue
            (W if (of is not None and not blank_n) else P)(f"page {i}: {issue}")
        for issue in _soft_issues(t):
            frag = re.search(r"'(.*)'", issue)
            if blank_n and frag and normalize(frag.group(1)) in blank_n:
                continue
            W(f"page {i}: {issue}")

    if canonical is None and CANONICAL.exists():
        try:
            canonical = load_canonical()
        except Exception as exc:  # noqa: BLE001
            W(f"could not load canonical JSON ({exc})")
            canonical = False
    known = canonical_fact_ids(canonical) if isinstance(canonical, dict) else set()
    if isinstance(canonical, dict) and not known:
        W("canonical JSON has no 'fact_id' keys; fact_id check skipped")

    if not isinstance(m["facts"], list):
        P("facts must be a list")
        return problems, warnings
    for j, f in enumerate(m["facts"]):
        if not isinstance(f, dict):
            P(f"facts[{j}] is not an object")
            continue
        fid = f.get("fact_id")
        label = f"fact {fid or j}"
        for key in ("fact_id", "entity", "quote"):
            if not isinstance(f.get(key), str) or not f.get(key).strip():
                P(f"{label}: {key} must be a non-empty string")
        if not isinstance(f.get("fields"), dict):
            P(f"{label}: fields must be an object")
        page = f.get("page")
        if not isinstance(page, int) or not (1 <= page <= m["pages"]):
            P(f"{label}: page {page!r} out of range 1..{m['pages']}")
            continue
        q = normalize(str(f.get("quote", "")))
        if len(q) > MAX_QUOTE_CHARS:
            P(f"{label}: quote is {len(q)} chars; keep quotes to one or two lines (<= {MAX_QUOTE_CHARS})")
        if page - 1 < len(check_texts) and q and q not in normalize(check_texts[page - 1]):
            elsewhere = locate_quote(check_texts, f["quote"])
            hint = f" (found on page(s) {elsewhere})" if elsewhere else ""
            P(f"{label}: quote not found on page {page}{hint}: {f['quote']!r}")
        if known and fid and fid not in known:
            P(f"{label}: fact_id not found in canonical JSON")
    return problems, warnings


def verify_manifest(target: str | os.PathLike, *, packet_dir: str | os.PathLike | None = None,
                    manifest_dir: str | os.PathLike | None = None,
                    canonical: dict | bool | None = None) -> list[str]:
    """Verify a manifest (doc_id or path) against its document; returns a list of problems
    (empty when everything checks out). See verify_manifest_detailed for the checks."""
    return verify_manifest_detailed(target, packet_dir=packet_dir, manifest_dir=manifest_dir,
                                    canonical=canonical)[0]


def finalize(doc_id: str, *, path: str | os.PathLike, title: str, category: str,
             document_date: str, author: str, facts: Sequence[dict], scanned: bool = False,
             official_form: dict | None = None, page_text: Sequence[str] | None = None,
             manifest_dir: str | os.PathLike | None = None, canonical: dict | bool | None = None,
             raise_on_problems: bool = True, quiet: bool = False) -> tuple[Path, list[str]]:
    """make_manifest + write_manifest + verify in one call (the usual end of a generator).

    Prints problems and warnings; raises SystemExit(1) on problems unless
    raise_on_problems=False. Returns (manifest_path, problems).
    """
    data = make_manifest(doc_id, path=path, title=title, category=category, document_date=document_date,
                         author=author, facts=facts, scanned=scanned, official_form=official_form,
                         page_text=page_text)
    mp = write_manifest(doc_id, data, manifest_dir)
    problems, warnings = verify_manifest_detailed(mp, packet_dir=Path(path).parent, canonical=canonical)
    if not quiet:
        for w in warnings:
            print("WARNING", w)
        for p in problems:
            print("PROBLEM", p)
        if not problems:
            print(f"OK {doc_id}: {data['pages']} page(s), {len(data['facts'])} fact(s) -> {mp}")
    if problems and raise_on_problems:
        raise SystemExit(1)
    return mp, problems


__all__ = [n for n in dir() if not n.startswith("_") and n not in {
    "annotations", "contextlib", "io", "json", "math", "os", "re", "sys", "time", "unicodedata", "np",
    "pdfplumber", "pdfium", "Image", "ImageDraw", "ImageFilter", "ImageFont", "ImageOps", "PdfReader",
    "PdfWriter", "Transformation", "ArrayObject", "ContentStream", "DictionaryObject", "NameObject",
    "StreamObject", "pdfmetrics", "TTFont", "rl_canvas", "dataclass", "Path", "Any", "Callable",
    "Iterable", "Sequence"}]
