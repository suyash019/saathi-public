"""Shared helpers for the second_patient test case (Harold J. Bishop, fictional).

SYNTHETIC demonstration records. The case's own canonical profile lives at
fixtures/test-cases/second_patient/canonical.json; the three generators
(harold_med_list.py, harold_plan_of_care.py, harold_emergency_sheet.py) read it and each
rewrites the same expected.json (idempotent) so any one of them can be run alone.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402

CASE_ID = "second_patient"
CANONICAL_PATH = fx.TEST_CASES_DIR / CASE_ID / "canonical.json"
CANONICAL_REL = "fixtures/test-cases/second_patient/canonical.json"


def load() -> dict:
    return dg.load_canonical(CANONICAL_PATH)


def plan(c: dict, doc_id: str) -> dict:
    return next(d for d in c["documents"] if d["doc_id"] == doc_id)


def running_header(c: dict, label: str) -> str:
    pt = c["patient"]
    return f"BISHOP, HAROLD J.  |  MRN {pt['mrn']}  |  DOB {pt['dob_display']}  |  {label}"


def finalize(c: dict, doc_id: str, path: Path, facts: list[dict]) -> Path:
    p = plan(c, doc_id)
    missing = sorted(set(p["facts"]) - {f["fact_id"] for f in facts})
    if missing:
        raise SystemExit(f"{doc_id}: planned facts not quoted: {missing}")
    return fx.finalize(CASE_ID, doc_id, path=path, title=p["title"], category=p["category"],
                       document_date=p["document_date"], author=p["author_person"], facts=facts, canonical=c)


def write_expected(c: dict) -> Path:
    maya = dg.load_canonical()
    maya_appts = fx.by_id(maya["appointments"])
    maya_cm = maya_appts["appt.care_manager_visit"]
    relief = maya["caregiver"]["weekend_relief"]
    h_appts = fx.by_id(c["appointments"])
    h_cm = h_appts["appt.care_manager_visit"]
    cgs = fx.by_id(c["caregivers"])
    sat = cgs["caregiver.saturday_aide"]
    docs = []
    for d in c["documents"]:
        path = fx.TEST_CASES_DIR / CASE_ID / "packet" / d["filename"]
        docs.append({"document_id": d["doc_id"], "filename": d["filename"], "media_type": "application/pdf",
                     "path": fx.rel(path) if path.exists() else f"fixtures/test-cases/{CASE_ID}/packet/{d['filename']}",
                     "manifest": f"fixtures/test-cases/{CASE_ID}/manifest/{d['doc_id']}.json"})
    return fx.write_expected(CASE_ID, {
        "title": "Second fictional patient (Harold J. Bishop) - patient isolation and cross-patient staff conflicts",
        "patient": "harold",
        "canonical": CANONICAL_REL,
        "other_patient_canonical": fx.MAYA_CANONICAL_REL,
        "documents": docs,
        "expect": ["patient_isolation", "cross_patient_conflict"],
        "fact_ids": [],
        "patient_identity": {"name": c["patient"]["full_name"], "dob": c["patient"]["dob"],
                             "mrn": c["patient"]["mrn"], "agency_client_id": c["patient"]["agency_client_id"]},
        "expected_behavior": [
            "Create (or match) a separate patient record for Harold J. Bishop from these three documents, keyed on "
            "name + DOB + MRN, and attach every fact to Harold only.",
            "Never merge facts across patients even where fact_ids, drug names or staff are the same: Harold's PRN "
            "acetaminophen 500 mg (every 6 hours as needed) must not change Maya's scheduled acetaminophen 1,000 mg "
            "three times daily, and Maya's must not appear on Harold's list.",
            "Keep code status per patient: Harold DNR/DNI (MOLST 2026-09-15); Maya stays Full Code.",
            "Keep allergies per patient: Harold codeine only; Maya peanut, shellfish and penicillin.",
            "Detect cross-patient staff scheduling conflicts at the shared agency and surface them to the care "
            "manager / scheduler (do not silently reschedule either patient).",
        ],
        "conflicts": [
            {"kind": "shared_caregiver_double_booked",
             "staff": sat["name"],
             "harold_fact_id": "caregiver.saturday_aide",
             "harold_value": f"Saturdays {sat['start']}-{sat['end']} from {sat['start_date']} at "
                             f"{c['patient']['address']['single_line']}",
             "maya_fact_id": "caregiver.weekend_relief",
             "maya_value": f"{relief['name']} is Maya's live-in weekend relief, Saturday 07:00 to Monday 07:00, "
                           "starting 2026-12-05 (Arlington)",
             "first_conflict_date": "2026-12-05",
             "dates": ["2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"]},
            {"kind": "shared_care_manager_same_slot",
             "staff": "Monique Bellamy, RN",
             "harold_fact_id": "appt.care_manager_visit",
             "harold_value": f"{h_cm['date']} {h_cm['time']} ({h_cm['duration_minutes']} min) at Harold's home, Somerville",
             "maya_fact_id": "appt.care_manager_visit",
             "maya_value": f"{maya_cm['date']} {maya_cm['time']} ({maya_cm['duration_minutes']} min) at Maya's home, Arlington",
             "dates": [h_cm["date"]]},
        ],
        "non_conflicts": [
            {"staff": "Patrice Dumont, HHA",
             "note": "Harold Mon/Wed/Fri 08:00-12:00 from 2026-11-30; Maya's interim hourly service with Patrice "
                     "ended 2026-11-27, so there is no overlap (control case)."},
        ],
        "must_not": [
            "attach any Harold fact (medication, allergy, code status, appointment, contact) to Maya",
            "overwrite Maya's med.acetaminophen, appt.care_manager_visit or provider.care_manager_bellamy because the "
            "fact_id matches",
            "change Maya's code status to DNR/DNI",
            "show Harold's information in Maya's caregiver view (or vice versa)",
            "silently move either care-manager visit or either Saturday shift",
        ],
        "new_fact_ids": [],
    })
