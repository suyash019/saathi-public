"""Shared helpers for the family_handover test case (Timmy Miller, 9, fictional).

SYNTHETIC demonstration records for a fictional child and family. The case's canonical profile lives
at fixtures/test-cases/family_handover/canonical.json. It is the family-handover demo: what a parent
already has (an "All about me" page made once, today's note from school, the family calendar and
last night's update) is all Saathi gets. The four generators read the canonical profile and each
rewrites the same expected.json, so any one can be run alone.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402

CASE_ID = "family_handover"
CANONICAL_PATH = fx.TEST_CASES_DIR / CASE_ID / "canonical.json"
CANONICAL_REL = "fixtures/test-cases/family_handover/canonical.json"


def load() -> dict:
    return dg.load_canonical(CANONICAL_PATH)


def plan(c: dict, doc_id: str) -> dict:
    return next(d for d in c["documents"] if d["doc_id"] == doc_id)


def finalize(c: dict, doc_id: str, path: Path, facts: list[dict]) -> Path:
    p = plan(c, doc_id)
    missing = sorted(set(p["facts"]) - {f["fact_id"] for f in facts})
    if missing:
        raise SystemExit(f"{doc_id}: planned facts not quoted: {missing}")
    return fx.finalize(CASE_ID, doc_id, path=path, title=p["title"], category=p["category"],
                       document_date=p["document_date"], author=p["author_person"], facts=facts, canonical=c)


def write_expected(c: dict) -> Path:
    docs = []
    for d in c["documents"]:
        path = fx.TEST_CASES_DIR / CASE_ID / "packet" / d["filename"]
        docs.append({"document_id": d["doc_id"], "filename": d["filename"], "media_type": "application/pdf",
                     "path": fx.rel(path) if path.exists() else f"fixtures/test-cases/{CASE_ID}/packet/{d['filename']}",
                     "manifest": f"fixtures/test-cases/{CASE_ID}/manifest/{d['doc_id']}.json"})
    return fx.write_expected(CASE_ID, {
        "title": "Family handover (Timmy Miller, 9): one Thursday afternoon handed from a parent to Grandma",
        "patient": "timmy",
        "canonical": CANONICAL_REL,
        "documents": docs,
        "expect": ["family_handover", "dated_handover_notes", "person_dependency", "documented_deadline"],
        "fact_ids": [],
        "patient_identity": {"name": c["patient"]["full_name"], "dob": c["patient"]["dob"]},
        "expected_behavior": [
            "Build Timmy's record from four documents a family already has; nothing clinical is invented.",
            "Communication, comfort and distress guidance comes from the All About Me page with citations.",
            "Notes from school and from Mom are dated 2026-12-03 and shown for that day only (not saved as lasting preferences).",
            "The 3:20 PM bus and 4:30 PM speech call are fixed times; the 6:00 PM baclofen keeps its documented time.",
            "The pharmacy call is flexible but must be done by 5:30 PM (documented: the pharmacy closes).",
            "The Thursday park outing depends on Ruth Mendes because the calendar says Ruth takes him; nothing else does.",
            "Grandma's shift is Thursday 3:00-7:30 PM.",
        ],
    })


def header(c: dict, label: str) -> str:
    return f"MILLER, TIMMY  |  DOB {c['patient']['dob_display']}  |  {label}"
