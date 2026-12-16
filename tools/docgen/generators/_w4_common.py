"""Shared helpers for the W4 intake/assessment generators (skipped by build_all: leading "_").

Juniper Lane Home Care (Synthetic) letterhead, running header and small canonical lookups.
All patient facts still come from canonical/maya.json; nothing here adds facts.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import docgen as dg  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402

_ISO_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")


def us(text: str) -> str:
    """Rewrite ISO dates (2026-11-13) inside canonical text as US dates (11/13/2026)."""
    return _ISO_RE.sub(lambda m: f"{m.group(2)}/{m.group(3)}/{m.group(1)}", str(text))


def d(iso: str) -> str:
    return dg.fmt_date(iso, "us")


def index(canonical: dict) -> dict[str, dict]:
    """Map every fact_id in the canonical JSON to the object that carries it."""
    out: dict[str, dict] = {}

    def walk(node):
        if isinstance(node, dict):
            fid = node.get("fact_id")
            if isinstance(fid, str):
                out[fid] = node
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(canonical)
    return out


def agency_letterhead(c: dict, department: str = "Client Services - RN Care Management",
                      style: str = "classic") -> dg.Letterhead:
    ag = c["agency"]
    street, rest = ag["address"].split(", ", 1)
    # "Suite 3, Lexington, MA 02421" -> line 1 street + suite, line 2 city/state/zip
    suite, city = rest.split(", ", 1)
    lic = ag["license"].replace("Home care agency license ", "License ")
    return dg.Letterhead(
        org=ag["name"],
        department=department,
        tagline=f"Private-duty home care  |  {lic}",
        address_lines=[f"{street}, {suite}", city],
        phone=ag["phone"], fax=ag["fax"], email=ag["email"],
        logo="leaf", color="#2F5D50", accent="#8DB580", style=style,
    )


def running_header(c: dict) -> str:
    p = c["patient"]
    return (f"ELLISON, MAYA R.  |  Client ID {p['other_identifiers']['agency_client_id']}  |  "
            f"DOB {p['dob_display']}")


def text_width(text: str, size: float, font: str = "Helvetica") -> float:
    return pdfmetrics.stringWidth(text, font, size)


def check_fit(label: str, texts, width: float, size: float, font: str = "Helvetica", pad: float = 8.0) -> None:
    """Fail loudly if a table cell that must stay on one line would wrap."""
    for t in texts:
        w = text_width(t, size, font)
        if w > width - pad:
            raise SystemExit(f"layout: {label} cell {t!r} needs {w:.0f}pt > {width - pad:.0f}pt")


def bullets(doc, items, style: str = "small", indent: float = 12, gap: float = 1.5):
    """Bulleted list whose bullets are vector dots, so the extracted text carries no
    unmapped glyph (the built-in Helvetica bullet extracts as '(cid:127)')."""
    from reportlab.lib import colors
    from reportlab.platypus import Paragraph, Table, TableStyle

    st = doc.style(style, spaceAfter=0, spaceBefore=0)
    size = st.fontSize
    color = st.textColor or colors.black

    def dot(c, w, h):
        c.setFillColor(color)
        c.circle(4.2, h - size * 0.62, max(1.2, size * 0.17), stroke=0, fill=1)

    rows = [[dg.drawing_flowable(indent, st.leading, dot), Paragraph(dg._para_text(it, "auto"), st)]
            for it in items]
    t = Table(rows, colWidths=[indent, doc.width - indent], hAlign="LEFT")
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                           ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), gap)]))
    return doc.add(t)


def section(doc, text: str, min_space: float = 110) -> None:
    """Level-1 section heading that never sits orphaned at the bottom of a page."""
    doc.cond_page_break(min_space)
    doc.heading(text, 1)
