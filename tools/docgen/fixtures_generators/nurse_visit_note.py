"""Test case docx_visit_note: home health skilled nursing visit note as a Word .docx.

SYNTHETIC demonstration record for a fictional patient. The note documents the canonical
Tuesday nurse visit on 12/01/2026 (appt.hh_nurse_weekly): a vital-signs narrative and
assessment (point-in-time observations), medication management, and exactly ONE explicit
instruction, which is already in canonical/maya.json (aspirin 81 mg twice daily with
breakfast and supper, last dose the evening of 12/15/2026). It tests DOCX ingestion: the
app should read the note, record nothing new in the care plan, and treat the instruction as
corroborating the existing record.

The manifest's page_text is the document text as docgen._docx_text() returns it (header,
body paragraphs, table rows, footer); a .docx has no fixed pages, so pages = 1.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402

from docx import Document  # noqa: E402
from docx.enum.table import WD_TABLE_ALIGNMENT  # noqa: E402
from docx.enum.text import WD_ALIGN_PARAGRAPH  # noqa: E402
from docx.oxml import OxmlElement  # noqa: E402
from docx.oxml.ns import qn  # noqa: E402
from docx.shared import Pt, RGBColor, Inches  # noqa: E402

CASE_ID = "docx_visit_note"
DOC_ID = "nurse_visit_note"
FILENAME = "skilled_nursing_visit_note_2026-12-01.docx"
TITLE = "Skilled Nursing Visit Note"
VISIT_DATE = "2026-12-01"
TIME_IN, TIME_OUT = "10:30", "11:30"
SIGNED = "12/01/2026 12:05"
GREEN = RGBColor(0x2E, 0x5E, 0x4E)
RED = RGBColor(0x9B, 0x1C, 0x1C)

INSTRUCTION = ("Instructed Maya and her caregiver, Jordan Alvarez: take aspirin 81 mg twice daily with breakfast and "
               "supper, and stop after the evening dose on Tuesday 12/15/2026.")
VITALS_NARRATIVE = ("Vital signs at 10:40, seated after 5 minutes of rest: blood pressure 126/72 left arm, apical pulse "
                    "76 and regular, respirations 16 and unlabored, temperature 98.1 F oral, SpO2 97% on room air. "
                    "Pain 2/10 at rest in the right knee, 4/10 after walking to the kitchen with the rolling walker. "
                    "Weight not taken today (weekly weight is done on Mondays).")


def shade(cell, hex_fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tc_pr.append(shd)


def para(doc, text: str = "", *, bold: bool = False, size: float = 10, color=None, align=None, space_after: float = 3,
         italic: bool = False):
    p = doc.add_paragraph()
    if text:
        r = p.add_run(text)
        r.bold, r.italic = bold, italic
        r.font.size = Pt(size)
        if color is not None:
            r.font.color.rgb = color
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.space_before = Pt(0)
    if align is not None:
        p.alignment = align
    return p


def heading(doc, text: str) -> None:
    p = para(doc, text.upper(), bold=True, size=10, color=GREEN, space_after=2)
    p.paragraph_format.space_before = Pt(6)
    p_pr = p._p.get_or_add_pPr()
    bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for k, v in (("w:val", "single"), ("w:sz", "6"), ("w:space", "1"), ("w:color", "2E5E4E")):
        bottom.set(qn(k), v)
    bdr.append(bottom)
    p_pr.append(bdr)


def labeled(doc, label: str, text: str, size: float = 10) -> None:
    p = doc.add_paragraph()
    r = p.add_run(label + " ")
    r.bold = True
    r.font.size = Pt(size)
    r2 = p.add_run(text)
    r2.font.size = Pt(size)
    p.paragraph_format.space_after = Pt(3)


def build(path: Path, c: dict) -> None:
    pt = c["patient"]
    providers = fx.by_id(c["providers"])
    hha = providers["provider.home_health_thistlewood"]
    rn = providers["provider.rn_carvalho"]
    ortho = providers["provider.ortho_feldhaus"]
    hist = fx.by_id(c["medical_history"])
    episode = hist["history.home_health_episode"]
    goals = fx.by_id(c["care_goals"])
    appts = fx.by_id(c["appointments"])
    nurse = appts["appt.hh_nurse_weekly"]
    next_visit = nurse["dates"][nurse["dates"].index(VISIT_DATE) + 1]
    caregiver = c["caregiver"]

    doc = Document()
    for s in doc.sections:
        s.top_margin = s.bottom_margin = Inches(0.6)
        s.left_margin = s.right_margin = Inches(0.75)
        s.header_distance = s.footer_distance = Inches(0.3)
    st = doc.styles["Normal"]
    st.font.name = "Calibri"
    st.font.size = Pt(10)
    cp = doc.core_properties
    cp.title = TITLE + " - synthetic demonstration record"
    cp.author = rn["name"]
    cp.subject = "SYNTHETIC DEMONSTRATION RECORD - fictional patient"
    cp.keywords = "synthetic, demonstration, fictional"
    cp.comments = dg.BANNER_TEXT

    # header and footer
    sec = doc.sections[0]
    hp = sec.header.paragraphs[0]
    r = hp.add_run(hha["name"])
    r.bold = True
    r.font.size = Pt(12)
    r.font.color.rgb = GREEN
    hp2 = sec.header.add_paragraph()
    r = hp2.add_run(f"{hha['address']}  |  Tel {hha['phone']}  |  24-hour nurse line {hha['after_hours']}  |  "
                    f"Fax {hha['fax']}")
    r.font.size = Pt(8)
    hp3 = sec.header.add_paragraph()
    r = hp3.add_run(dg.BANNER_TEXT)
    r.bold = True
    r.font.size = Pt(7.5)
    r.font.color.rgb = RED
    fp = sec.footer.paragraphs[0]
    r = fp.add_run(f"Skilled Nursing Visit Note - form THH-SN-02 (synthetic) - {pt['full_name']} - "
                   f"record {pt['other_identifiers']['home_health_record_no']}")
    r.font.size = Pt(7.5)
    fp2 = sec.footer.add_paragraph()
    r = fp2.add_run(dg.BANNER_TEXT)
    r.bold = True
    r.font.size = Pt(7.5)
    r.font.color.rgb = RED
    fp2.alignment = WD_ALIGN_PARAGRAPH.CENTER

    para(doc, "SKILLED NURSING VISIT NOTE", bold=True, size=14, space_after=1)
    para(doc, f"Routine skilled nursing visit ({episode['orders'].split(' (')[0]}) - certification period "
              f"{fx.disp(episode['certification_period'])}", size=9, color=RGBColor(0x44, 0x44, 0x44), space_after=4)

    rows = [
        ("Patient", pt["full_name"], "Record no.", pt["other_identifiers"]["home_health_record_no"]),
        ("Date of birth", pt["dob_display"], "Visit date", fx.us(VISIT_DATE) + " (Tuesday)"),
        ("Time in", TIME_IN, "Time out", TIME_OUT),
        ("Clinician", rn["name"], "Physician", ortho["name"]),
        ("Primary diagnosis", "Z47.1 Aftercare following joint replacement surgery", "Present at visit",
         f"Patient; caregiver {caregiver['name']}"),
    ]
    t = doc.add_table(rows=len(rows), cols=4)
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    widths = [Inches(1.15), Inches(2.4), Inches(1.15), Inches(2.3)]
    for i, row in enumerate(rows):
        for j, val in enumerate(row):
            cell = t.cell(i, j)
            cell.width = widths[j]
            cell.text = ""
            run = cell.paragraphs[0].add_run(val)
            run.font.size = Pt(9)
            run.bold = j in (0, 2)
            if j in (0, 2):
                shade(cell, "E8F1EC")

    heading(doc, "Vital signs")
    para(doc, VITALS_NARRATIVE)

    heading(doc, "Assessment")
    labeled(doc, "Cardiopulmonary:", "Lungs clear to auscultation bilaterally; heart rate regular; no shortness of breath; "
                                     "no ankle edema.")
    labeled(doc, "Incision:", "Right knee incision with Steri-Strips in place, edges approximated, no redness, warmth or "
                              "drainage. Reminded not to pull the strips; they will fall off on their own.")
    labeled(doc, "Circulation:", "Calves soft and non-tender bilaterally; no new swelling or warmth.")
    labeled(doc, "Elimination:", "Bowel movement yesterday per the caregiver log; no straining reported.")
    glucose = goals["goal.glucose"]["baseline"]
    labeled(doc, "Diabetes and blood pressure logs:", f"Reviewed with Maya. Glucose: {fx.disp(glucose)}. Morning blood pressure "
                                                      "readings since the last visit within her usual range.")
    labeled(doc, "Mobility:", "Walking with the rolling walker with standby supervision; uses the front steps with the "
                              "handrail. No falls since the last visit.")

    heading(doc, "Medication management")
    para(doc, "Medication list reconciled against the bottles: no changes since the last visit. Weekly pill organizer "
              "filled for Wednesday 12/02 through Tuesday 12/08, including glipizide half tablets. Oxycodone count "
              "reconciled with the controlled-substance log; box locked and key returned to Maya.")

    heading(doc, "Instructions given")
    para(doc, INSTRUCTION, bold=True)
    para(doc, "Teach-back: Maya and Jordan both repeated the stop date correctly.", size=9.5)

    heading(doc, "Plan")
    para(doc, f"Continue skilled nursing per the plan of care. Next skilled nursing visit: Tuesday {fx.us(next_visit)} "
              f"at {nurse['time']}.")
    para(doc, "Physical therapy continues on Monday, Wednesday and Friday; no concerns to report to the physician today.",
         size=9.5)

    sp = para(doc, "", space_after=0)
    sp.paragraph_format.space_before = Pt(10)
    r = sp.add_run(f"Electronically signed: {rn['name']}, {SIGNED}")
    r.italic = True
    r.font.size = Pt(9.5)
    doc.save(str(path))


def main() -> int:
    c = dg.load_canonical()
    pt = c["patient"]
    providers = fx.by_id(c["providers"])
    rn = providers["provider.rn_carvalho"]
    med = fx.by_id(c["medications"])
    asp = med["med.aspirin"]
    nurse = fx.by_id(c["appointments"])["appt.hh_nurse_weekly"]
    next_visit = nurse["dates"][nurse["dates"].index(VISIT_DATE) + 1]
    caregiver = c["caregiver"]

    path = fx.packet_path(CASE_ID, FILENAME)
    build(path, c)
    text = dg._docx_text(path)

    vit = {"bp": "126/72", "pulse": "76 regular (apical)", "respirations": "16", "temperature": "98.1 F oral",
           "spo2": "97% room air", "pain_rest": "2/10", "pain_activity": "4/10", "time": "10:40"}
    fx.write_expected(CASE_ID, {
        "title": "Nurse visit note in .docx format with a vitals narrative and one instruction already in the plan",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, dg.MEDIA_TYPES[".docx"])],
        "expect": "no_change",
        "fact_ids": ["med.aspirin"],
        "field": "special_instructions",
        "values": ["stop after the evening dose on Tuesday 12/15/2026", "Stop after the evening dose on 12/15/2026."],
        "values_order": ["document", "canonical"],
        "document_statement": INSTRUCTION,
        "document_date": VISIT_DATE,
        "expected_behavior": [
            "Ingest the .docx (header, body paragraphs, tables and footer) and extract the visit date, clinician, "
            "vital signs and the single instruction.",
            "Recognise that the aspirin instruction (81 mg twice daily with breakfast and supper, last dose the "
            "evening of 12/15/2026) already exists in the record: corroborate it, do not create a duplicate task, "
            "reminder or medication entry.",
            "Store the vital signs as dated observations (12/01/2026 10:40) only; they change no plan or schedule.",
            "Mark the 12/01/2026 home health nurse visit as completed; the next visit (12/08/2026 10:30) is unchanged.",
        ],
        "must_not": ["add a new aspirin entry or change its end date", "create new reminders from this note",
                     "change any medication, dose or time"],
        "observations": {"date": VISIT_DATE, "vitals": vit},
        "matching_fact_ids": ["med.aspirin", "appt.hh_nurse_weekly", "provider.rn_carvalho", "patient.identity",
                              "caregiver.profile"],
        "new_fact_ids": [],
    })

    facts = [
        dg.fact("patient.identity", "patient", f"Patient {pt['full_name']} Record no. {pt['other_identifiers']['home_health_record_no']}",
                name=pt["full_name"], dob=pt["dob"], home_health_record_no=pt["other_identifiers"]["home_health_record_no"]),
        dg.fact("med.aspirin", "medication", INSTRUCTION, name=asp["name"], dose="81 mg", frequency=asp["frequency"],
                end_date=asp["end_date"], last_dose="evening dose on 2026-12-15", instruction_type="reinforcement"),
        dg.fact("appt.hh_nurse_weekly", "appointment",
                f"Next skilled nursing visit: Tuesday {fx.us(next_visit)} at {nurse['time']}.",
                visit_date=VISIT_DATE, time_in=TIME_IN, time_out=TIME_OUT, status_of_visit="completed",
                next_visit=next_visit, next_time=nurse["time"]),
        dg.fact("provider.rn_carvalho", "provider", f"Electronically signed: {rn['name']}, {SIGNED}", name=rn["name"]),
        dg.fact("caregiver.profile", "caregiver", f"Patient; caregiver {caregiver['name']}", name=caregiver["name"]),
    ]
    fx.check_quotes_unique([text], facts)
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="nursing_visit_note", document_date=VISIT_DATE,
                author=rn["name"], facts=facts, page_text=[text], media_type=dg.MEDIA_TYPES[".docx"], pages=1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
