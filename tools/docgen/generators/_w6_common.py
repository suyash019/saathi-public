"""Shared helpers for the W6 admin/log generators (service agreement, consents, advance
directive, shift notes, daily care log template, incident report form).

Skipped by build_all (leading underscore). Every value about the patient comes from the
canonical profile; this module only formats it.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.platypus import Paragraph, Table, TableStyle  # noqa: E402

JLHC_GREEN = "#2F5D50"
JLHC_ACCENT = "#9CC5A1"


def canon() -> dict:
    return dg.load_canonical()


def by_id(c: dict, fid: str) -> dict:
    """Return the canonical object whose fact_id is ``fid`` (KeyError if missing)."""
    found = []

    def walk(o):
        if found:
            return
        if isinstance(o, dict):
            if o.get("fact_id") == fid:
                found.append(o)
                return
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(c)
    if not found:
        raise KeyError(fid)
    return found[0]


def plan(c: dict, doc_id: str) -> dict:
    for d in c["documents"]:
        if d.get("doc_id") == doc_id:
            return d
    raise KeyError(doc_id)


def us(iso: str) -> str:
    """2026-11-17 -> 11/17/2026."""
    return dg.fmt_date(iso, "us")


def split_address(single_line: str) -> tuple[str, str]:
    """'1185 Harrowgate Avenue, Suite 3, Lexington, MA 02421' -> (street part, 'Lexington, MA 02421')."""
    parts = [p.strip() for p in single_line.split(",")]
    return ", ".join(parts[:-2]), ", ".join(parts[-2:])


def jlhc_letterhead(c: dict, style: str = "classic", department: str | None = None,
                    tagline: str | None = "Private-duty home care  -  personal care, companionship, homemaking") -> dg.Letterhead:
    a = c["agency"]
    street, city = split_address(a["address"])
    return dg.Letterhead(
        org=a["name"], address_lines=[street, city], phone=a["phone"], fax=a["fax"], email=a["email"],
        website=None, department=department, tagline=tagline, logo="leaf", color=JLHC_GREEN,
        accent=JLHC_ACCENT, style=style)


def client_header_line(c: dict) -> str:
    p = c["patient"]
    return f"Client: {p['full_name']}  |  DOB {p['dob_display']}  |  Client ID {c['agency']['client_id']}"


def bullets(doc: dg.DocBuilder, items, style: str = "body", indent: float = 12, **overrides):
    """Bulleted paragraphs whose bullet glyph extracts cleanly (TTF bullet font)."""
    st = doc.style(style, leftIndent=indent, bulletIndent=2, spaceAfter=1.5,
                   bulletFontName=dg.font("Arial"), **overrides)
    return [doc.add(Paragraph(dg._para_text(it, "auto"), st, bulletText="•")) for it in items]


def form_title(doc: dg.DocBuilder, title: str, sub: str | None = None, size: float = 13.5):
    doc.paragraph(title, style="title", fontSize=size, leading=size * 1.2, spaceAfter=1)
    if sub:
        doc.paragraph(sub, style="subtitle", fontSize=8.5, spaceAfter=4)


def boxes(options, size: float = 7.5, font_name: str = "Helvetica", gap: float = 9.0, prompt: str | None = None,
          mark: str = "x"):
    """Inline checkbox group usable inside a table cell. options: [(label, checked)] or [label]."""
    opts = [(o, False) if isinstance(o, str) else (str(o[0]), bool(o[1])) for o in options]
    return dg.CheckboxGroup(opts, prompt=prompt, font_name=font_name, size=size, layout="inline", gap=gap,
                            mark=mark)


def blank(width_chars: int = 18) -> str:
    return "_" * width_chars


def kv_grid(doc: dg.DocBuilder, rows, widths=(0.15, 0.35, 0.15, 0.35), font_size=8.4, label_bg="#E3EDE6",
            label_font="Helvetica-Bold"):
    """Label/value grid. rows: (label, value) for a full-width row or (l1, v1, l2, v2)."""
    st = doc.style("cell", fontSize=font_size, leading=font_size * 1.22)
    lst = doc.style("cell", fontSize=font_size - 0.8, leading=(font_size - 0.8) * 1.22, fontName=label_font,
                    textColor=colors.HexColor("#333333"))
    data, cmds = [], []
    for ri, r in enumerate(rows):
        if len(r) == 2:
            data.append([Paragraph(dg.esc(r[0]), lst), Paragraph(dg._para_text(r[1], "auto"), st), "", ""])
            cmds.append(("SPAN", (1, ri), (3, ri)))
            cmds.append(("BACKGROUND", (0, ri), (0, ri), dg.to_color(label_bg)))
        else:
            data.append([Paragraph(dg.esc(r[0]), lst), Paragraph(dg._para_text(r[1], "auto"), st),
                         Paragraph(dg.esc(r[2]), lst), Paragraph(dg._para_text(r[3], "auto"), st)])
            cmds.append(("BACKGROUND", (0, ri), (0, ri), dg.to_color(label_bg)))
            cmds.append(("BACKGROUND", (2, ri), (2, ri), dg.to_color(label_bg)))
    t = Table(data, colWidths=doc._widths(widths, 4))
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 3.5), ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                           ("TOPPADDING", (0, 0), (-1, -1), 2.2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.6),
                           ("GRID", (0, 0), (-1, -1), 0.45, colors.HexColor("#7A7A7A"))] + cmds))
    doc.add(t)
    return t


def section_table(doc: dg.DocBuilder, rows, col_widths, *, header=None, font_size=7.6, header_bg=None,
                  zebra=False, grid="full", extra=None, row_heights=None, valign="TOP"):
    """Table with tight padding for form-like layouts (cells may be flowables)."""
    st = doc.style("cell", fontSize=font_size, leading=font_size * 1.22)
    hst = doc.style("cell_header", fontSize=font_size, leading=font_size * 1.22)
    data = []
    if header:
        data.append([Paragraph(dg.esc(h), hst) if isinstance(h, str) else h for h in header])
    for r in rows:
        data.append([Paragraph(dg._para_text(v, "auto"), st) if isinstance(v, str) else v for v in r])
    widths = doc._widths(col_widths, len(data[0]))
    t = Table(data, colWidths=widths, rowHeights=row_heights, repeatRows=1 if header else 0)
    line = colors.HexColor("#7A7A7A")
    cmds = [("VALIGN", (0, 0), (-1, -1), valign),
            ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]
    if grid == "full":
        cmds.append(("GRID", (0, 0), (-1, -1), 0.45, line))
    elif grid == "box":
        cmds.append(("BOX", (0, 0), (-1, -1), 0.6, line))
    elif grid == "horizontal":
        cmds.append(("LINEBELOW", (0, 0), (-1, -1), 0.35, line))
    if header:
        cmds.append(("BACKGROUND", (0, 0), (-1, 0), dg.to_color(header_bg or "#E3EDE6")))
    if zebra:
        cmds.append(("ROWBACKGROUNDS", (0, 1 if header else 0), (-1, -1),
                     [colors.white, colors.HexColor("#F4F7F5")]))
    cmds.extend(extra or [])
    t.setStyle(TableStyle(cmds))
    doc.add(t)
    return t
