"""Shared helpers for the TEST-CASE fixture generators (not part of the primary packet).

SYNTHETIC demonstration records for fictional patients. Each test case lives in
fixtures/test-cases/<case_id>/ with the same layout as the primary packet:

    fixtures/test-cases/<case_id>/packet/<document file>
    fixtures/test-cases/<case_id>/manifest/<doc_id>.json     (same manifest contract)
    fixtures/test-cases/<case_id>/expected.json              (expected system behaviour)
    fixtures/test-cases/second_patient/canonical.json        (second patient only)

Manifests quote facts by fact_id. A fact the test document introduces on purpose (a new
medication, a new exercise) has a fact_id that is NOT in the canonical profile; such ids
are listed in expected.json under "new_fact_ids", and verification accepts exactly those
in addition to the canonical ids.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Sequence

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "lib"))

import docgen as dg  # noqa: E402

TEST_CASES_DIR = dg.REPO / "fixtures" / "test-cases"
MAYA_CANONICAL_REL = "tools/docgen/canonical/maya.json"


# --------------------------------------------------------------------------------------
# paths
# --------------------------------------------------------------------------------------

def case_dir(case_id: str) -> Path:
    d = TEST_CASES_DIR / case_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def packet_path(case_id: str, filename: str) -> Path:
    return dg.packet_path(filename, case_dir(case_id) / "packet")


def manifest_dir(case_id: str) -> Path:
    d = case_dir(case_id) / "manifest"
    d.mkdir(parents=True, exist_ok=True)
    return d


def rel(p: Path) -> str:
    return Path(p).resolve().relative_to(dg.REPO).as_posix()


# --------------------------------------------------------------------------------------
# small text helpers
# --------------------------------------------------------------------------------------

def by_id(items: Sequence[dict]) -> dict[str, dict]:
    return {it["fact_id"]: it for it in items}


def us(iso: str | None) -> str:
    return dg.fmt_date(iso, "us") if iso else ""


def disp(text: str | None) -> str:
    """Canonical free text as printed: ISO dates become MM/DD/YYYY."""
    if not text:
        return ""
    return re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda m: f"{m.group(2)}/{m.group(3)}/{m.group(1)}", text)


def ampm(hhmm: str) -> str:
    """'07:30' -> '7:30 AM', '20:00' -> '8:00 PM'."""
    h, m = (int(x) for x in hhmm.split(":"))
    suf = "AM" if h < 12 else "PM"
    h12 = h % 12 or 12
    return f"{h12}:{m:02d} {suf}"


# --------------------------------------------------------------------------------------
# expected.json and manifests
# --------------------------------------------------------------------------------------

def write_expected(case_id: str, data: dict) -> Path:
    """Write fixtures/test-cases/<case_id>/expected.json (UTF-8, stable key order)."""
    out = case_dir(case_id) / "expected.json"
    data = dict(data)
    data.setdefault("case_id", case_id)
    data.setdefault("synthetic", True)
    data.setdefault("new_fact_ids", [])
    ordered = {"case_id": data.pop("case_id")}
    ordered.update(data)
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(ordered, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    return out


def load_expected(case_id: str) -> dict:
    p = TEST_CASES_DIR / case_id / "expected.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def case_canonical(case_id: str) -> dict:
    """The canonical profile a case is checked against (its own canonical.json if present)."""
    own = TEST_CASES_DIR / case_id / "canonical.json"
    return dg.load_canonical(own if own.exists() else dg.CANONICAL)


def augmented_canonical(canonical: dict, new_fact_ids: Sequence[str]) -> dict:
    """Canonical profile plus the fact_ids the test document introduces on purpose."""
    return {"canonical": canonical, "test_case_new_facts": [{"fact_id": f} for f in new_fact_ids]}


def verify_case_manifest(case_id: str, manifest: Path, *, canonical: dict | None = None,
                         new_fact_ids: Sequence[str] | None = None) -> tuple[list[str], list[str]]:
    canonical = canonical if canonical is not None else case_canonical(case_id)
    if new_fact_ids is None:
        new_fact_ids = load_expected(case_id).get("new_fact_ids", [])
    return dg.verify_manifest_detailed(manifest, packet_dir=TEST_CASES_DIR / case_id / "packet",
                                       canonical=augmented_canonical(canonical, new_fact_ids))


def finalize(case_id: str, doc_id: str, *, path: Path, title: str, category: str, document_date: str,
             author: str, facts: Sequence[dict], scanned: bool = False, official_form: dict | None = None,
             page_text: Sequence[str] | None = None, media_type: str | None = None, pages: int | None = None,
             canonical: dict | None = None, new_fact_ids: Sequence[str] = (), quiet: bool = False) -> Path:
    """make_manifest + write into the case's manifest folder + verify (exit 1 on problems)."""
    data = dg.make_manifest(doc_id, path=path, title=title, category=category, document_date=document_date,
                            author=author, facts=facts, scanned=scanned, official_form=official_form,
                            page_text=page_text, media_type=media_type, pages=pages)
    mp = dg.write_manifest(doc_id, data, manifest_dir(case_id))
    problems, warnings = verify_case_manifest(case_id, mp, canonical=canonical, new_fact_ids=new_fact_ids)
    if not quiet:
        for w in warnings:
            print("WARNING", w)
        for p in problems:
            print("PROBLEM", p)
        if not problems:
            print(f"OK {case_id}/{doc_id}: {data['pages']} page(s), {len(data['facts'])} fact(s) -> {rel(mp)}")
    if problems:
        raise SystemExit(1)
    return mp


def check_quotes_unique(page_texts: Sequence[str], facts: Sequence[dict]) -> None:
    """Fail early (with a readable message) when a quote is not on the page text."""
    missing = [f["quote"] for f in facts if not dg.locate_quote(page_texts, f["quote"])]
    if missing:
        raise SystemExit("quotes not found:\n  " + "\n  ".join(missing))


def doc_entry(case_id: str, doc_id: str, path: Path, media_type: str) -> dict:
    return {"document_id": doc_id, "filename": path.name, "media_type": media_type,
            "path": rel(path), "manifest": rel(manifest_dir(case_id) / f"{doc_id}.json")}


__all__ = [n for n in dir() if not n.startswith("_")]
