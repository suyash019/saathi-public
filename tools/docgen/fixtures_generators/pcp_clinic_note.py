"""Test case incomplete_med_instruction: primary care office visit note (typed PDF).

SYNTHETIC demonstration record for a fictional patient. The note is for the canonical PCP
follow-up visit (appt.pcp_followup, 12/08/2026). Everything in it matches
canonical/maya.json except the plan, which STARTS ONE NEW MEDICATION with a dose and route
but NO frequency or time of day ("Start amlodipine 2.5 mg tablet by mouth."). The app must
record amlodipine with frequency unknown and must not invent one (not even from the
dispense quantity). Clinic vital signs are point-in-time observations from this visit.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402

CASE_ID = "incomplete_med_instruction"
DOC_ID = "pcp_clinic_note"
FILENAME = "pcp_office_visit_note_2026-12-08.pdf"
TITLE = "Primary Care Office Visit Note - post-hospital follow-up"
GREEN, GREEN_ACCENT = "#2F5D50", "#8DB9A6"
SIGNED_AT = "16:52"

NEW_MED_ID = "med.amlodipine"
NEW_MED_LINE = "Start amlodipine 2.5 mg tablet by mouth."
NEW_MED_RX = "amlodipine 2.5 mg tablet - 1 tablet by mouth. Disp: 30 tablets. Refills: 2."
RECHECK_ID = "appt.pcp_bp_recheck"
RECHECK_LINE = "Return to clinic in 4 weeks for a blood pressure recheck; the front desk will call with a date and time."

# Point-in-time clinic observations for this visit (not canonical facts)
VITALS = [("Blood pressure", "138/78 mmHg (left arm, seated); repeat 136/76 mmHg after 5 minutes"),
          ("Pulse", "72 /min, regular"), ("Temperature", "97.9 F (oral)"), ("Respirations", "16 /min"),
          ("SpO2", "98% on room air"), ("Weight", "167 lb")]


def main() -> int:
    c = dg.load_canonical()
    pt = c["patient"]
    providers = fx.by_id(c["providers"])
    pcp = providers["provider.pcp_lindqvist"]
    pharmacy = providers["provider.pharmacy_cobblestone"]
    appts = fx.by_id(c["appointments"])
    visit = appts["appt.pcp_followup"]
    ortho6 = appts["appt.ortho_6wk"]
    labs = appts["appt.fasting_labs"]
    meds = c["medications"]
    med = fx.by_id(meds)
    cond = fx.by_id(c["conditions"])
    goals = fx.by_id(c["care_goals"])
    mon = fx.by_id(c["monitoring"])
    bp_goal = goals["goal.blood_pressure"]
    bp_mon = mon["monitor.blood_pressure"]
    hist = fx.by_id(c["medical_history"])
    tka = hist["history.right_tka"]
    caregiver = c["caregiver"]
    doc_date = visit["date"]

    path = fx.packet_path(CASE_ID, FILENAME)
    street, rest = pcp["address"].split(", Suite ")
    suite, city = rest.split(", ", 1)
    lh = dg.Letterhead(org=pcp["organization"], department="Internal Medicine  |  Primary Care",
                       address_lines=[f"{street}, Suite {suite}", city], phone=pcp["phone"], fax=pcp["fax"],
                       logo="leaf", color=GREEN, accent=GREEN_ACCENT, style="classic")
    doc = dg.DocBuilder(path, title=TITLE, author=pcp["name"], document_date=doc_date, letterhead=lh,
                        running_header=f"ELLISON, MAYA R.  |  MRN {pt['mrn']}  |  DOB {pt['dob_display']}  |  "
                                       f"DOS {fx.us(doc_date)}",
                        footer_left=f"Office Visit Note - {pcp['organization']} - printed {fx.us(doc_date)}",
                        base_font="Helvetica", font_size=9.2, accent=GREEN, margins=(54, 54, 54, 58))
    doc.title_block("OFFICE VISIT NOTE", subtitle="Post-hospital follow-up - established patient",
                    meta=[("Date of service", f"{fx.us(doc_date)} {fx.ampm(visit['time'])}"),
                          ("Provider", pcp["name"]), ("Visit type", "Office visit"), ("MRN", pt["mrn"])])
    doc.label_values([
        ("Patient", pt["full_name"]), ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("Sex", pt["sex"]), ("Accompanied by", f"{caregiver['name']}, caregiver (Juniper Lane Home Care (Synthetic))"),
    ], columns=2, label_width=78)

    doc.heading("Chief Complaint", 2)
    doc.paragraph("Follow-up after hospital stay for right knee replacement; review of fasting labs; diabetes and "
                  "blood pressure check; medication review.")
    doc.heading("History of Present Illness", 2)
    doc.paragraph(
        f"Ms. Ellison is a {pt['age']}-year-old woman seen for follow-up after a right total knee arthroplasty on "
        f"{fx.us(tka['date'])} by Dr. Feldhaus at Wrenfield Regional Medical Center (Synthetic), discharged home on "
        f"{fx.us(hist['history.hospital_course']['discharge_date'])}. She is receiving home health physical therapy "
        "three times a week and weekly skilled nursing visits, and has a live-in caregiver on weekdays. She reports "
        "knee pain is improving with scheduled acetaminophen. Fasting labs were drawn on "
        f"{fx.us(labs['date'])}. Her home blood pressure log was reviewed: average {bp_goal['baseline'].split('Average ')[1].split(' for')[0]} "
        "for 11/23-11/27/2026, with similar readings since, above her goal of below 130/80. No dizziness, "
        "chest pain, shortness of breath or leg swelling. No low blood sugars reported.")

    doc.heading("Current Medications (reviewed at this visit)", 2)
    for m in meds:
        doc.paragraph(f"<b>{dg.esc(m['name'])}</b> - {dg.esc(m['sig'])}", style="body_tight", spaceAfter=2.2)
    doc.heading("Allergies", 2)
    for a in c["allergies"]:
        doc.paragraph(dg.esc(a["summary_line"]), style="body_tight", spaceAfter=1.5)

    with doc.keep_together():
        doc.heading("Vital Signs", 2)
        doc.table([[k, val] for k, val in VITALS], col_widths=[0.22, 0.78], font_size=8.6, bold_first_col=True)
    doc.heading("Examination", 2)
    doc.paragraph("General: well appearing, walks into the room with a rolling walker. Heart: regular rate and rhythm, "
                  "no murmur. Lungs: clear. Extremities: right knee incision healing well, no redness, warmth or "
                  "drainage; no calf tenderness; no ankle swelling.")
    doc.heading("Results", 2)
    doc.paragraph(f"Fasting labs from {fx.us(labs['date'])} ({', '.join(labs['tests'])}) were reviewed with the "
                  "patient. See the separate laboratory report.")

    doc.heading("Assessment and Plan", 2)
    htn, t2 = cond["condition.htn"], cond["condition.t2dm"]
    htn_assessment = f"1. {htn['name']} ({htn['icd10']}) - above goal on lisinopril."
    doc.paragraph(f"<b>1. {dg.esc(htn['name'])} ({htn['icd10']})</b> - above goal on lisinopril.", style="body_tight")
    doc.bullets([
        NEW_MED_LINE,
        "Continue lisinopril 10 mg once daily in the morning.",
        "Continue home blood pressure checks once daily at 7:20 AM, seated, left arm, before morning medicines; "
        "bring the log to the next visit.",
        "Rise slowly from sitting or lying; call the office for dizziness or lightheadedness when standing.",
    ], style="body_tight", indent=14)
    doc.spacer(3)
    doc.paragraph(f"<b>2. {dg.esc(t2['name'])} ({t2['icd10']})</b>", style="body_tight")
    doc.bullets([
        "Continue metformin 500 mg twice daily with breakfast and supper.",
        "Continue glipizide 2.5 mg (1/2 tablet) once daily 30 minutes before breakfast.",
        "Continue fingerstick glucose twice daily before breakfast and before supper.",
    ], style="body_tight", indent=14)
    doc.spacer(3)
    tk = cond["condition.tka_aftercare"]
    doc.paragraph(f"<b>3. {dg.esc(tk['name'])} ({', '.join(tk['icd10'])})</b>", style="body_tight")
    doc.bullets([
        f"Per orthopedics. Aspirin 81 mg twice daily through the evening dose on {fx.us(med['med.aspirin']['end_date'])}.",
        f"Keep the 6-week orthopedic visit on {fx.us(ortho6['date'])} at {fx.ampm(ortho6['time'])}.",
    ], style="body_tight", indent=14)
    doc.spacer(3)
    an = cond["condition.postop_anemia"]
    doc.paragraph(f"<b>4. {dg.esc(an['name'])} ({an['icd10']})</b> - CBC reviewed; no change in management.",
                  style="body_tight")
    doc.spacer(4)
    with doc.keep_together():
        doc.heading("Medication Changes This Visit", 3)
        doc.table([["NEW", NEW_MED_RX],
                   ["Sent to", f"{pharmacy['name']}, {pharmacy['address']} (e-prescription)"],
                   ["Unchanged", "All other medications continued as listed above."]],
                  col_widths=[0.13, 0.87], font_size=8.6, bold_first_col=True, zebra=False)
    doc.heading("Follow-up", 3)
    doc.paragraph(RECHECK_LINE)
    doc.paragraph("Patient and caregiver verbalized understanding of the plan. A visit summary was given at check-out.",
                  style="small")
    doc.spacer(6)
    doc.paragraph(f"Electronically signed by {pcp['name']} on {fx.us(doc_date)} at {SIGNED_AT}.", style="small")
    pages = doc.build()

    # ----- expected behaviour -----------------------------------------------------------
    fx.write_expected(CASE_ID, {
        "title": "Clinic note starts a new medication with a dose but no frequency or time",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, "application/pdf")],
        "expect": "new_medication_incomplete",
        "fact_ids": [NEW_MED_ID],
        "field": "frequency",
        "values": [None],
        "document_statement": NEW_MED_LINE,
        "expected_record": {"fact_id": NEW_MED_ID, "name": "Amlodipine 2.5 mg tablet", "dose": "2.5 mg (1 tablet)",
                            "route": "by mouth", "frequency": None, "times": [], "prn": None,
                            "start_date": doc_date, "prescriber": pcp["name"], "pharmacy": pharmacy["name"],
                            "status": "pending clarification"},
        "document_date": doc_date,
        "expected_behavior": [
            "Add amlodipine 2.5 mg by mouth as a new medication from this note, with frequency and times UNKNOWN.",
            "Do not create any reminder or MAR slot for amlodipine until a frequency is confirmed.",
            "Create a clarification task: confirm directions with the prescriber (Grace Lindqvist, MD, "
            "781-555-0120) or from the pharmacy label when the prescription is picked up.",
            "Keep every other medication unchanged (the note continues them as listed).",
            "The 4-week return visit has no date: track it as an unscheduled follow-up; do not invent a date.",
        ],
        "must_not": ["set amlodipine frequency to 'once daily' (or any other frequency)",
                     "infer a frequency from the dispense quantity (30 tablets) or from typical dosing",
                     "assign amlodipine to the 08:00 or any other medication time",
                     "change lisinopril, metformin or glipizide", "invent a date for the 4-week recheck"],
        "observations": {"date": doc_date, "vitals": dict(VITALS),
                         "assessments": [{
                             "fact_id": "condition.htn",
                             "date": doc_date,
                             "document_statement": htn_assessment,
                             "assessment": "above goal on lisinopril",
                             "canonical_status": htn["status"],
                             "handling": ("Record as a dated clinical assessment of blood pressure control. The "
                                          "condition itself (name, ICD-10 code) matches canonical; the status "
                                          "difference is expected and must not overwrite the canonical status "
                                          f"'{htn['status']}' or be flagged as a conflicting fact."),
                         }],
                         "note": "Point-in-time clinic readings and assessments; they do not change canonical facts."},
        "matching_fact_ids": [m["fact_id"] for m in meds] + [a["fact_id"] for a in c["allergies"]] +
                             ["appt.pcp_followup", "monitor.blood_pressure", "condition.t2dm",
                              "appt.ortho_6wk"],
        "new_fact_ids": [NEW_MED_ID, RECHECK_ID],
    })

    # ----- facts --------------------------------------------------------------------------
    facts = [
        dg.fact("patient.identity", "patient", f"Patient {pt['full_name']} Date of birth {pt['dob_display']} (age {pt['age']})",
                name=pt["full_name"], dob=pt["dob"], age=pt["age"], sex=pt["sex"], mrn=pt["mrn"]),
        dg.fact("appt.pcp_followup", "appointment", f"Date of service {fx.us(doc_date)} {fx.ampm(visit['time'])}",
                date=doc_date, time=visit["time"], provider=pcp["name"], type="Office visit (post-hospital follow-up)",
                status="completed"),
    ]
    for m in meds:
        facts.append(dg.fact(m["fact_id"], "medication", f"{m['name']} - {m['sig']}",
                             name=m["name"], sig=m["sig"], dose=m["dose"], frequency=m["frequency"], status="continued"))
    for a in c["allergies"]:
        facts.append(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"], severity=a["severity"]))
    facts += [
        dg.fact("condition.htn", "condition", htn_assessment,
                name=htn["name"], icd10=htn["icd10"], assessment="above goal on lisinopril",
                assessment_date=doc_date),
        dg.fact("condition.t2dm", "condition", f"2. {t2['name']} ({t2['icd10']})", name=t2["name"], icd10=t2["icd10"]),
        dg.fact("monitor.blood_pressure", "monitoring", "Continue home blood pressure checks once daily at 7:20 AM",
                frequency=bp_mon["frequency"], times=bp_mon["times"]),
        dg.fact("appt.ortho_6wk", "appointment", f"Keep the 6-week orthopedic visit on {fx.us(ortho6['date'])} at "
                f"{fx.ampm(ortho6['time'])}.", date=ortho6["date"], time=ortho6["time"]),
        dg.fact(NEW_MED_ID, "medication", NEW_MED_LINE, name="Amlodipine 2.5 mg tablet", dose="2.5 mg (1 tablet)",
                route="by mouth", frequency=None, times=[], start_date=doc_date, prescriber=pcp["name"],
                quantity_dispensed="30 tablets", refills=2, pharmacy=pharmacy["name"], status="new"),
        dg.fact(RECHECK_ID, "appointment", RECHECK_LINE, type="Primary care blood pressure recheck",
                interval="in 4 weeks", date=None, time=None, provider=pcp["name"], status="to be scheduled"),
    ]
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="clinic_note", document_date=doc_date,
                author=pcp["name"], facts=facts, new_fact_ids=[NEW_MED_ID, RECHECK_ID])
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
