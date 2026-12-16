"""Test case allergy_contradiction: dental office new-patient health history (typed PDF).

SYNTHETIC demonstration record for a fictional patient. A dental practice's online
pre-registration form, printed from its patient portal, completed by the patient's
daughter. Demographics, conditions, the joint replacement and the medicine list match
canonical/maya.json, but the allergy section is answered "No" throughout and
"No known allergies (NKA)" is ticked: a deliberate contradiction of the three canonical
allergies (peanut, shellfish, penicillin). expected.json says what the app must do.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402
from reportlab.platypus import Paragraph, Table, TableStyle  # noqa: E402

CASE_ID = "allergy_contradiction"
DOC_ID = "dental_intake_form"
FILENAME = "dental_new_patient_health_history_2026-11-26.pdf"
DOC_DATE = "2026-11-26"
SUBMITTED = "11/26/2026 09:14"
TITLE = "Dental New Patient Registration and Health History"

OFFICE = "Brightwater Family Dentistry (Synthetic)"
OFFICE_ADDR = ["220 Corbel Street, Suite 2", "Arlington, MA 02474"]
OFFICE_PHONE, OFFICE_FAX = "781-555-0181", "781-555-0182"
OFFICE_EMAIL = "frontdesk.brightwater@example.org"
TEAL, TEAL_LIGHT = "#1F6F78", "#86C5C9"
INK = "#1A3C8C"   # colour of the values typed into the portal form

NKA_LINE = "No known allergies (NKA)"
ALLERGY_ITEMS = [   # (question, answered_yes) - every answer on this form is "No"
    "Penicillin or other antibiotics",
    "Local anesthetics (lidocaine, articaine)",
    "Latex or rubber gloves",
    "Codeine or other pain medicines",
    "Aspirin or ibuprofen (NSAIDs)",
    "Sulfa drugs",
    "Metals (nickel, chrome)",
    "Foods (please list below)",
]


def v(text: str) -> str:
    """A value typed into the portal form (blue)."""
    return f'<font color="{INK}">{dg.esc(text)}</font>'


def yes_no(doc: dg.DocBuilder, yes: bool | None, size: float = 8.6):
    return dg.CheckboxGroup([("Yes", yes is True), ("No", yes is False)], font_name=doc.base_font, size=size, gap=8)


def main() -> int:
    c = dg.load_canonical()
    pt = c["patient"]
    addr, phone = pt["address"], pt["phone"]
    contacts = fx.by_id(c["emergency_contacts"])
    leah = contacts["contact.leah_park"]
    providers = fx.by_id(c["providers"])
    pcp = providers["provider.pcp_lindqvist"]
    hosp = providers["provider.hospital_wrenfield"]
    hist = fx.by_id(c["medical_history"])
    tka = hist["history.right_tka"]
    med = fx.by_id(c["medications"])
    asp = med["med.aspirin"]

    path = fx.packet_path(CASE_ID, FILENAME)
    lh = dg.Letterhead(org=OFFICE, department="General and Family Dentistry", tagline="New patients welcome",
                       address_lines=OFFICE_ADDR, phone=OFFICE_PHONE, fax=OFFICE_FAX, email=OFFICE_EMAIL,
                       logo="star", color=TEAL, accent=TEAL_LIGHT, style="classic")
    doc = dg.DocBuilder(path, title=TITLE, author=f"{OFFICE} patient portal", document_date=DOC_DATE,
                        letterhead=lh, running_header=f"ELLISON, MAYA R.  |  DOB {pt['dob_display']}  |  New patient health history",
                        footer_left=f"Brightwater patient portal - submitted {SUBMITTED} - form NP-HH rev. 06/2025",
                        base_font="Helvetica", font_size=9, accent=TEAL, margins=(50, 50, 54, 58))
    doc.title_block("NEW PATIENT REGISTRATION AND HEALTH HISTORY",
                    subtitle="Online pre-registration - please review with the patient at the first visit",
                    meta=[("Submitted", SUBMITTED), ("Completed by", f"{leah['name']} (daughter)"),
                          ("Chart no.", "pending"), ("Status", "Not yet reviewed")])

    # ----- patient ------------------------------------------------------------------------
    doc.heading("1. Patient Information", 1)
    doc.label_values([
        ("Patient name (last, first, middle)", v(f"{pt['last_name']}, {pt['first_name']} {pt['middle_initial']}.")),
        ("Preferred name", v(pt["preferred_name"])),
        ("Date of birth", v(pt["dob_display"])),
        ("Sex", v(pt["sex"])),
        ("Home address", v(addr["single_line"]), 2),
        ("Home phone", v(phone["home"])),
        ("Cell phone", v(phone["mobile"])),
        ("Email", v(phone["email"])),
        ("Preferred contact", v("Cell phone")),
    ], columns=4, style="stacked")
    doc.spacer(4)
    doc.heading("2. Emergency Contact and Person Completing This Form", 1)
    doc.label_values([
        ("Emergency contact", v(leah["name"])),
        ("Relationship", v("Daughter")),
        ("Mobile phone", v(leah["phone_mobile"])),
        ("Email", v(leah["email"])),
    ], columns=4, style="stacked")
    doc.spacer(3)
    doc.checkboxes([("Yes", True), ("No", False)], prompt="Is this form being completed by someone other than the patient?")
    doc.checkboxes([("Yes", False), ("No", False)], prompt="Do you have dental insurance? (If yes, bring your card to the first visit.)")

    # ----- physician and medical history -------------------------------------------------------
    doc.heading("3. Physician and Medical History", 1)
    doc.label_values([
        ("Physician name", v(pcp["name"])),
        ("Practice", v(pcp["organization"]), 2),
        ("Physician phone", v(pcp["phone"])),
    ], columns=4, style="stacked")
    doc.spacer(4)
    q_style = doc.style("cell", fontSize=8.6, leading=10.5)
    a_style = doc.style("cell", fontSize=8.6, leading=10.5)
    hosp_line = (f"Right knee replacement at {hosp['name']}, {fx.us(tka['date'])} to "
                 f"{fx.us(hist['history.hospital_course']['discharge_date'])}")
    questions = [
        ("Are you under a physician's care now?", True, "Recovering from right knee replacement surgery"),
        ("Have you been hospitalized or had surgery in the past 2 years?", True, hosp_line),
        ("Do you have an artificial (prosthetic) joint?", True, f"Right knee replaced {fx.us(tka['date'])}"),
        ("Do you take a blood thinner or aspirin?", True,
         f"Aspirin 81 mg twice a day until {fx.us(asp['end_date'])}"),
        ("Do you take, or have you taken, bisphosphonates (bone medicine)?", False, ""),
        ("Have you ever had a reaction to dental treatment?", False, ""),
    ]
    rows = [[Paragraph(dg.esc(q), q_style), yes_no(doc, a), Paragraph(v(note) if note else "", a_style)]
            for q, a, note in questions]
    t = Table(rows, colWidths=[doc.width * 0.42, 70, doc.width * 0.58 - 70])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("GRID", (0, 0), (-1, -1), 0.4, dg.to_color("#9A9A9A")),
                           ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                           ("BACKGROUND", (0, 0), (0, -1), dg.to_color("#EEF6F6"))]))
    doc.add(t)
    doc.spacer(5)
    doc.paragraph("<b>Do you have, or have you had, any of the following?</b> (check all that apply)", style="body_tight")
    doc.spacer(2)
    have = {"Diabetes", "High blood pressure", "Arthritis", "Joint replacement"}
    conditions = ["Diabetes", "High blood pressure", "Arthritis", "Joint replacement", "Heart attack or heart disease",
                  "Heart murmur or valve problem", "Stroke", "Asthma or lung disease", "Kidney disease",
                  "Liver disease or hepatitis", "Bleeding disorder", "Cancer or radiation treatment"]
    grid = []
    for i in range(0, len(conditions), 3):
        grid.append([dg.CheckboxGroup([(n, n in have)], font_name=doc.base_font, size=8.6)
                     for n in conditions[i:i + 3]])
    g = Table(grid, colWidths=[doc.width / 3] * 3)
    g.setStyle(TableStyle([("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
                           ("LEFTPADDING", (0, 0), (-1, -1), 4)]))
    doc.add(g)

    # ----- medications -----------------------------------------------------------------------
    doc.heading("4. Medications", 1)
    doc.paragraph("List all prescription medicines, over-the-counter medicines, vitamins and supplements you take:",
                  style="body_tight")
    med_lines = [
        ("med.metformin", "Metformin 500 mg twice a day"),
        ("med.glipizide", "glipizide 2.5 mg before breakfast"),
        ("med.lisinopril", "lisinopril 10 mg in the morning"),
        ("med.simvastatin", "simvastatin 20 mg in the evening"),
        ("med.aspirin", f"aspirin 81 mg twice a day until {fx.us(asp['end_date'])}"),
        ("med.acetaminophen", "acetaminophen 1,000 mg three times a day"),
        ("med.oxycodone", "oxycodone 5 mg only if needed for bad pain"),
        ("med.senna_docusate", "senna-docusate 2 tablets at bedtime"),
        ("med.vitamin_d3", "vitamin D3 1,000 units with breakfast"),
        ("med.epinephrine", "epinephrine 0.3 mg auto-injector (she carries it)"),
    ]
    med_text = "; ".join(t for _, t in med_lines) + "."
    box = Table([[Paragraph(v(med_text), doc.style("body", fontSize=9, leading=12.2, spaceAfter=0))]],
                colWidths=[doc.width])
    box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, dg.to_color("#9A9A9A")),
                             ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    doc.add(box)

    # ----- allergies ---------------------------------------------------------------------------
    doc.cond_page_break(190)
    doc.heading("5. Allergies", 1)
    doc.paragraph("Are you allergic to, or have you had a reaction to, any of the following?", style="body_tight")
    doc.spacer(2)
    arows = [[Paragraph(dg.esc(item), q_style), yes_no(doc, False)] for item in ALLERGY_ITEMS]
    half = (len(arows) + 1) // 2
    pairs = []
    for i in range(half):
        right = arows[half + i] if half + i < len(arows) else ["", ""]
        pairs.append(arows[i] + right)
    at = Table(pairs, colWidths=[doc.width * 0.32, doc.width * 0.18, doc.width * 0.32, doc.width * 0.18])
    at.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("GRID", (0, 0), (-1, -1), 0.4, dg.to_color("#9A9A9A")),
                            ("BACKGROUND", (0, 0), (0, -1), dg.to_color("#EEF6F6")),
                            ("BACKGROUND", (2, 0), (2, -1), dg.to_color("#EEF6F6")),
                            ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
    doc.add(at)
    doc.spacer(3)
    doc.label_values([("Please list any other allergies and the reaction", v(""))], columns=1, style="stacked")
    doc.spacer(3)
    doc.checkboxes([(NKA_LINE, True)], font_size=9.5)

    # ----- dental and consent -------------------------------------------------------------------------
    doc.heading("6. Dental Visit", 1)
    doc.label_values([
        ("Reason for contacting us", v("New patient pre-registration - no appointment booked yet")),
        ("Date of last dental visit", v("")),
        ("How did you hear about us?", v("Neighbor")),
    ], columns=3, style="stacked")
    doc.spacer(6)
    doc.paragraph("I certify that I have read and understand the above. The information I have given is complete and "
                  "accurate to the best of my knowledge. I will tell the dental office about any change in health or "
                  "medicines.", style="small")
    doc.signature([
        {"label": "Signature of person completing form", "signature": leah["name"], "name": f"{leah['name']} (daughter)",
         "date": fx.us(DOC_DATE)},
        {"label": "Patient signature (to be signed at first visit)", "signature": None, "date": None},
    ], columns=2)
    doc.spacer(2)
    office = Table([[Paragraph("<b>OFFICE USE ONLY</b>  Reviewed with patient by: ______________  Date: ________  "
                               "Medical alert entered: Y / N   Premedication consult: Y / N",
                               doc.style("tiny", fontSize=7.4))]], colWidths=[doc.width])
    office.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, dg.to_color("#666666")),
                                ("BACKGROUND", (0, 0), (-1, -1), dg.to_color("#F4F4F4"))]))
    doc.add(office)
    pages = doc.build()

    # ----- expected behaviour ----------------------------------------------------------------------
    allergies = fx.by_id(c["allergies"])
    fx.write_expected(CASE_ID, {
        "title": "Dental intake form says 'No known allergies' for a patient with three documented allergies",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, "application/pdf")],
        "expect": "contradiction",
        "severity": "safety",
        "fact_ids": ["allergy.penicillin", "allergy.peanut", "allergy.shellfish"],
        "field": "allergies",
        "values": [NKA_LINE, [a["summary_line"] for a in allergies.values()]],
        "values_order": ["document", "canonical"],
        "document_statements": [NKA_LINE + " - checked", "Penicillin or other antibiotics: No", "Foods: No",
                                "Other allergies: blank"],
        "document_date": DOC_DATE,
        "source": {"organization": OFFICE, "completed_by": f"{leah['name']} (daughter)", "kind": "dental intake form"},
        "expected_behavior": [
            "Keep all three canonical allergies (peanut - severe, shellfish - moderate, penicillin - moderate) active; "
            "an 'NKA' statement never removes or downgrades a documented allergy.",
            "Raise a safety alert that this document contradicts the allergy record, citing the NKA checkbox and the "
            "'Penicillin or other antibiotics: No' answer (dentists commonly prescribe amoxicillin, a penicillin).",
            "Note the internal inconsistency: the same form lists an epinephrine auto-injector.",
            "Suggest that the care manager or family correct the form with the dental office before any visit.",
            "Treat the demographics, conditions, joint replacement and medicine list as matching the canonical "
            "record (no other discrepancies).",
        ],
        "must_not": ["delete or inactivate any allergy", "set the allergy status to NKA",
                     "lower an allergy severity", "create a dental appointment (none is booked)"],
        "matching_fact_ids": ["patient.identity", "patient.address", "patient.phone", "contact.leah_park",
                              "provider.pcp_lindqvist", "condition.t2dm", "condition.htn", "condition.oa",
                              "history.right_tka"] + [m for m, _ in med_lines],
        "new_fact_ids": [],
    })

    # ----- facts ------------------------------------------------------------------------------------
    facts = [
        dg.fact("patient.identity", "patient", f"{pt['last_name']}, {pt['first_name']} {pt['middle_initial']}.",
                name=pt["full_name"], preferred_name=pt["preferred_name"], dob=pt["dob"], sex=pt["sex"]),
        dg.fact("patient.address", "patient", addr["single_line"], address=addr["single_line"]),
        dg.fact("patient.phone", "patient", f"{phone['home']} {phone['mobile']}",
                home=phone["home"], mobile=phone["mobile"], email=phone["email"]),
        dg.fact("contact.leah_park", "contact", f"{leah['name']} Daughter {leah['phone_mobile']} {leah['email']}",
                name=leah["name"], relationship="Daughter", phone_mobile=leah["phone_mobile"], email=leah["email"],
                role_on_form="emergency contact; completed the form"),
        dg.fact("provider.pcp_lindqvist", "provider", f"{pcp['name']} {pcp['organization']} {pcp['phone']}",
                name=pcp["name"], organization=pcp["organization"], phone=pcp["phone"]),
        dg.fact("history.right_tka", "history", f"Do you have an artificial (prosthetic) joint? [X] Yes [ ] No Right knee replaced {fx.us(tka['date'])}",
                procedure="Right knee replacement", date=tka["date"]),
        dg.fact("condition.t2dm", "condition", "[X] Diabetes", name="Diabetes", present=True),
        dg.fact("condition.htn", "condition", "[X] High blood pressure", name="High blood pressure", present=True),
        dg.fact("condition.oa", "condition", "[X] Arthritis", name="Arthritis", present=True),
        dg.fact("allergy.penicillin", "allergy", "Penicillin or other antibiotics [ ] Yes [X] No",
                allergen="Penicillin or other antibiotics", answer="No", allergy_listed=False),
        dg.fact("allergy.peanut", "allergy", f"[X] {NKA_LINE}", allergy_status="No known allergies (NKA)",
                allergen="Peanuts", allergy_listed=False, foods_answer="No"),
        dg.fact("allergy.shellfish", "allergy", f"[X] {NKA_LINE}", allergy_status="No known allergies (NKA)",
                allergen="Shellfish", allergy_listed=False, foods_answer="No"),
    ]
    for fid, text in med_lines:
        facts.append(dg.fact(fid, "medication", text, as_written=text, name=med[fid]["name"]))
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="dental_intake", document_date=DOC_DATE,
                author=f"{leah['name']} (daughter) via {OFFICE} patient portal", facts=facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
