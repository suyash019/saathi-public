"""Shared helpers for the W5 care-plan generators (skipped by build_all: name starts with "_").

plan_of_care, assignment_sheet, preferences_profile and cdc_complete_care_plan import this
module. It only formats facts taken from the canonical profile; it adds no patient facts.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any, Iterable, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402

# Entity type per fact_id prefix (manifest "entity").
ENTITY = {
    "patient": "patient", "caregiver": "caregiver", "agency": "agency",
    "condition": "condition", "history": "history", "allergy": "allergy",
    "diet": "diet", "food": "food_preference", "med": "medication",
    "monitor": "monitoring", "pt": "physical_therapy", "func": "functional_status",
    "appt": "appointment", "contact": "contact", "provider": "provider", "goal": "goal",
    "safety": "safety", "routine": "routine", "pref": "preference", "task": "household_task",
    "care": "care_task", "advance": "advance_directive",
}

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
DAY3 = {d: d[:3] for d in DAYS}


def entity_of(fact_id: str) -> str:
    return ENTITY.get(fact_id.split(".", 1)[0], fact_id.split(".", 1)[0])


def index_facts(canonical: Any) -> dict[str, dict]:
    """Map every fact_id in the canonical JSON to the object that carries it."""
    out: dict[str, dict] = {}

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            fid = node.get("fact_id")
            if isinstance(fid, str):
                out[fid] = node
            for k, v in node.items():
                if k != "fact_id":
                    walk(v)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(canonical)
    return out


def plan_entry(canonical: dict, doc_id: str) -> dict:
    for d in canonical["documents"]:
        if d.get("doc_id") == doc_id:
            return d
    raise KeyError(doc_id)


def juniper_letterhead(canonical: dict, style: str = "classic") -> dg.Letterhead:
    ag = canonical["agency"]
    street, rest = ag["address"].split(", ", 1)
    return dg.Letterhead(
        org=ag["name"],
        department="Private-Duty Home Care - Client Services",
        tagline=ag["license"].replace("Home care agency license", "Licensed home care agency"),
        address_lines=[street, rest, f"24-hour on-call {ag['after_hours_on_call']}"],
        phone=ag["phone"], fax=ag["fax"], email=ag["email"],
        logo="leaf", color="#2E5E4E", accent="#8DB596", style=style,
    )


def hhmm_12(t: str) -> str:
    """'07:30' -> '7:30 AM' (formatting only)."""
    h, m = (int(x) for x in t.split(":"))
    suffix = "AM" if h < 12 else "PM"
    h12 = h % 12 or 12
    return f"{h12}:{m:02d} {suffix}" if m else f"{h12} {suffix}"


def us(iso: str) -> str:
    return dg.fmt_date(iso, "us")


def dow_us(iso: str) -> str:
    return dg.fmt_date(iso, "%a ") + dg.fmt_date(iso, "us")


def text_width(s: str, font_name: str, size: float) -> float:
    return pdfmetrics.stringWidth(s, font_name, size)


def fit_col_widths(rows: Sequence[Sequence[str]], header: Sequence[str] | None, total: float,
                   font_name: str, size: float, bold_font: str | None = None,
                   flex: Iterable[int] = (-1,), pad: float = 8.5,
                   min_flex: float = 60.0) -> list[float]:
    """Column widths (points): every non-flex column gets the width of its longest cell
    (so it never wraps); the flex columns share whatever is left."""
    n = max(len(r) for r in list(rows) + ([header] if header else []))
    flex_idx = {i % n for i in flex}
    widths = [0.0] * n
    for i in range(n):
        if i in flex_idx:
            continue
        w = 0.0
        for r in rows:
            if i < len(r) and r[i] is not None:
                for line in str(r[i]).split("\n"):
                    w = max(w, text_width(line, font_name, size))
        if header and i < len(header) and header[i]:
            for word_line in str(header[i]).split("\n"):
                w = max(w, text_width(word_line, bold_font or font_name, size) * 0.6)
        widths[i] = w + pad
    rest = total - sum(widths)
    if rest < min_flex * len(flex_idx):
        raise ValueError(f"columns too wide: {widths} total {total}")
    for i in flex_idx:
        widths[i] = rest / len(flex_idx)
    return widths


def check_assigned(facts: list[dict], assigned: Sequence[str], doc_id: str) -> None:
    got = [f["fact_id"] for f in facts]
    missing = [f for f in assigned if f not in got]
    extra = [f for f in got if f not in assigned]
    dups = sorted({f for f in got if got.count(f) > 1})
    if missing or extra or dups:
        raise SystemExit(f"{doc_id}: missing={missing} extra={extra} duplicates={dups}")


def fact(fid: str, quote: str, page: int | None = None, **fields: Any) -> dict:
    return dg.fact(fid, entity_of(fid), quote, page=page, fields=fields)
