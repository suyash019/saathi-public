"""Test case conflicting_dose: updated OUTSIDE pharmacy medication list (typed PDF).

SYNTHETIC demonstration record for a fictional patient. The document is the written
summary a Part D plan's medication therapy management (MTM) pharmacist mails after a
comprehensive medication review: a cover letter plus a Personal Medication List laid out
after the CMS Part D MTM Program Standardized Format (Form CMS-10396). Our own layout;
no CMS file is copied.

Every value comes from canonical/maya.json EXCEPT one deliberate discrepancy: metformin is
listed as 2 tablets (1,000 mg) twice daily, while the canonical dose is 1 tablet (500 mg)
twice daily. expected.json describes the behaviour the app must show (flag, do not apply).
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402
from pypdf import PdfReader, PdfWriter  # noqa: E402
from reportlab.platypus import Spacer  # noqa: E402

CASE_ID = "conflicting_dose"
DOC_ID = "outside_pharmacy_med_list"
FILENAME = "outside_pharmacy_personal_medication_list_2026-11-24.pdf"
DOC_DATE = "2026-11-24"           # date prepared / letter date
CMR_DATE = "2026-11-20"           # telephone review (narrative context for the letter)
TITLE = "Personal Medication List (updated) - Part D MTM program, outside pharmacy"

# Fictional MTM provider (an outside pharmacy, not the patient's dispensing pharmacy)
MTM_ORG = "Harborlight Rx Clinical Pharmacy Services (Synthetic)"
MTM_DEPT = "Medication Therapy Management Program"
MTM_ADDR = ["410 Wexcombe Plaza, Suite 900", "Providence, RI 02903"]
MTM_PHONE = "888-555-0193"
MTM_FAX = "888-555-0194"
MTM_HOURS = "Monday through Friday, 8:00 AM to 8:00 PM Eastern (TTY 711)"
PHARMACIST = "Teodora Vasquez, PharmD"
CMR_REF = "SYN-CMR-261120-0482"
FORM_FOOTER = "Form CMS-10396 (01/12) Form Approved OMB No. 0938-1154"
NAVY, TEAL = "#1E3A5F", "#4F9DA6"

# The deliberate discrepancy (document value vs canonical value)
DISCREPANT = "med.metformin"
DOC_METFORMIN_DOSE = "1,000 mg (2 tablets)"
DOC_METFORMIN_HOW = "Take 2 tablets (1,000 mg) by mouth twice daily with breakfast and supper."

PRA = ("According to the Paperwork Reduction Act of 1995, no persons are required to respond to a collection of "
       "information unless it displays a valid OMB control number. The valid OMB number for this information "
       "collection is 0938-1154. The time required to complete this information collection is estimated to average "
       "37.76 minutes per response, including the time to review instructions, searching existing data resources, "
       "gather the data needed, and complete and review the information collection. If you have any comments "
       "concerning the accuracy of the time estimate(s) or suggestions for improving this form, please write to: "
       "CMS, Attn: PRA Reports Clearance Officer, 7500 Security Boulevard, Baltimore, Maryland 21244-1850.")


HEADER_H = 66.0


def draw_header(cv, w: float, h: float) -> None:
    """MTM provider header (first page of each document only): logo, name, program, one contact line."""
    from reportlab.lib import colors
    dg.draw_logo(cv, "pill", 0, h - 38, 36, NAVY, TEAL)
    cv.setFillColor(dg.to_color(NAVY))
    cv.setFont("Helvetica-Bold", 14)
    cv.drawString(46, h - 14, MTM_ORG)
    cv.setFont("Helvetica", 8.5)
    cv.setFillColor(colors.HexColor("#444444"))
    cv.drawString(46, h - 26, f"{MTM_DEPT}  |  serving Harborlight Rx PDP (Synthetic) members")
    cv.setFont("Helvetica-Bold", 8)
    cv.setFillColor(dg.to_color(NAVY))
    cv.drawRightString(w, h - 38, "Harborlight Rx PDP (Synthetic)")
    cv.setFont("Helvetica", 7)
    cv.drawRightString(w, h - 47, "Medicare Prescription Drug Plan")
    cv.setStrokeColor(dg.to_color(NAVY))
    cv.setLineWidth(1.4)
    cv.line(0, 15, w, 15)
    cv.setStrokeColor(dg.to_color(TEAL))
    cv.setLineWidth(0.6)
    cv.line(0, 12, w, 12)
    cv.setFont("Helvetica", 7.3)
    cv.setFillColor(colors.HexColor("#333333"))
    cv.drawString(0, 2, f"{MTM_ADDR[0]}, {MTM_ADDR[1]}  |  Tel {MTM_PHONE} (TTY 711)  |  Fax {MTM_FAX}  |  www.example.org")


def first_sentence(text: str) -> str:
    i = text.find(". ")
    return text if i < 0 else text[: i + 1]


def how_i_use_it(m: dict) -> str:
    return DOC_METFORMIN_HOW if m["fact_id"] == DISCREPANT else m["sig"]


# --------------------------------------------------------------------------------------
# cover letter (1 page)
# --------------------------------------------------------------------------------------

def build_cover_letter(out: Path, c: dict, pml_pages: int) -> None:
    pt = c["patient"]
    addr = pt["address"]
    leah = fx.by_id(c["emergency_contacts"])["contact.leah_park"]
    doc = dg.DocBuilder(out, title=TITLE, author=f"{PHARMACIST}, {MTM_ORG}", document_date=DOC_DATE,
                        footer_left=FORM_FOOTER, base_font="Times-Roman", font_size=12, accent=NAVY,
                        margins=(66, 66, 40, 62))
    doc.add(dg.drawing_flowable(doc.width, HEADER_H, draw_header))
    doc.spacer(16)
    member_id = pt["payer"]["part_d"].split(", RxBIN")[0].split(", member ID ")[1]
    from reportlab.platypus import Paragraph, Table, TableStyle
    small = doc.style("body", fontName="Helvetica", fontSize=8.5, leading=11, spaceAfter=0)
    ref_box = Table([[Paragraph(dg.esc(t), small)] for t in (
        "Harborlight Rx PDP (Synthetic)", f"Member ID {member_id}", f"CMR reference {CMR_REF}",
        "Comprehensive medication review summary")], colWidths=[doc.width * 0.38])
    ref_box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, dg.to_color("#9AA5B1")),
                                 ("BACKGROUND", (0, 0), (-1, -1), dg.to_color("#F2F5F8")),
                                 ("TOPPADDING", (0, 0), (-1, -1), 1), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5)]))
    body = doc.style("body", spaceAfter=0, leading=15)
    addr_cell = [Paragraph(dg.esc(dg.fmt_date(DOC_DATE, "long")), body), Spacer(1, 14)] + [
        Paragraph(dg.esc(t), body) for t in (f"Ms. {pt['full_name']}", addr["street"],
                                              f"{addr['city']}, {addr['state']} {addr['zip']}")]
    top = Table([[addr_cell, ref_box]], colWidths=[doc.width * 0.62, doc.width * 0.38])
    top.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                             ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    doc.add(top)
    doc.spacer(14)
    doc.paragraph("Dear Ms. Ellison:", style="body")
    doc.spacer(2)
    doc.paragraph(f"Thank you for talking with me on {dg.fmt_date(CMR_DATE, 'long')} about your health and medications. "
                  "Medicare's MTM (Medication Therapy Management) program helps you make sure that your medications "
                  "are working.")
    doc.paragraph("Along with this letter is your updated medication list (Personal Medication List). We updated it "
                  "after your hospital stay so that it includes the medicines you started when you went home after "
                  "your knee surgery. The medication list will help you keep track of your medications and how to use "
                  "them the right way.")
    doc.bullets([
        "Have your medication list with you when you talk with your doctors, pharmacists, and other health care providers.",
        "Ask your doctors, pharmacists, and other health care providers to update it at every visit.",
        "Take your medication list with you if you go to the hospital or emergency room.",
        "Give a copy of the medication list to your family or caregivers.",
    ], indent=16)
    doc.spacer(4)
    doc.paragraph(f"If you want to talk about this letter or your medication list, please call me at {MTM_PHONE}, "
                  f"{MTM_HOURS}. I look forward to working with you and your doctors to help you stay healthy through "
                  "the Harborlight Rx PDP (Synthetic) MTM program.")
    doc.spacer(6)
    doc.paragraph("Sincerely,")
    doc.add(dg.drawing_flowable(doc.width, 34, lambda cv, w, h: cv.drawImage(
        dg._image_reader(dg.handwriting_image("Teodora Vasquez", font="Script", px=64)), 0, 2, width=150, height=28,
        mask="auto")))
    doc.paragraph(f"{PHARMACIST}<br/>Clinical Pharmacist, {MTM_ORG}", style="body_tight")
    doc.spacer(10)
    doc.paragraph(f"Enclosure: Personal Medication List (updated), {pml_pages} pages", style="small")
    doc.paragraph(f"cc: {leah['name']} (daughter; present for the review with Ms. Ellison's permission)", style="small")
    doc.build()


# --------------------------------------------------------------------------------------
# personal medication list
# --------------------------------------------------------------------------------------

def build_pml(out: Path, c: dict) -> int:
    pt = c["patient"]
    providers = fx.by_id(c["providers"])
    pharmacy = providers["provider.pharmacy_cobblestone"]
    name_dob = f"{pt['full_name']}, DOB: {pt['dob_display']}"
    doc = dg.DocBuilder(out, title=TITLE, author=f"{PHARMACIST}, {MTM_ORG}", document_date=DOC_DATE,
                        running_header=f"PERSONAL MEDICATION LIST FOR {name_dob} (Continued)",
                        footer_left=FORM_FOOTER, base_font="Times-Roman", font_size=11.5, accent=NAVY,
                        margins=(64, 64, 40, 62))
    doc.add(dg.drawing_flowable(doc.width, HEADER_H, draw_header))
    doc.spacer(10)
    doc.paragraph(f"<b>PERSONAL MEDICATION LIST FOR {dg.esc(name_dob)}</b>", style="body",
                  fontName="Helvetica-Bold", fontSize=13.5)
    doc.paragraph("This medication list was made for you after we talked. We also used information from your "
                  f"pharmacy claims at {dg.esc(pharmacy['name'])}, your hospital discharge papers, and your daughter, "
                  "Leah M. Park.")
    instr_left = [
        "Use blank rows to add new medications. Then fill in the dates you started using them.",
        "Cross out medications when you no longer use them. Then write the date and why you stopped using them.",
        "Ask your doctors, pharmacists, and other healthcare providers to update this list at every visit.",
    ]
    from reportlab.platypus import Paragraph, Table, TableStyle
    st = doc.style("body", fontSize=11, leading=13.5, leftIndent=10, bulletIndent=0, spaceAfter=2,
                   bulletFontName=dg.bullet_font())
    left_cell = [Paragraph(dg.esc(t), st, bulletText="•") for t in instr_left]
    right_cell = [Paragraph("Keep this list up-to-date with:", doc.style("body", fontSize=11, spaceAfter=2))]
    right_cell.append(dg.CheckboxGroup([(item, False) for item in ("prescription medications", "over the counter drugs",
                                                                    "herbals", "vitamins", "minerals")],
                                       font_name="Times-Roman", size=11, layout="vertical", marker="none", indent=4))
    box = Table([[left_cell, right_cell]], colWidths=[doc.width * 0.62, doc.width * 0.38])
    box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.8, dg.to_color(NAVY)), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                             ("LEFTPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 6),
                             ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    doc.add(box)
    doc.spacer(4)
    doc.paragraph("If you go to the hospital or emergency room, take this list with you. Share this with your family "
                  "or caregivers too.")
    doc.paragraph(f"<b>DATE PREPARED: {fx.us(DOC_DATE)}</b>", style="right", fontName="Helvetica-Bold", fontSize=11)
    allergy_text = "; ".join(a["summary_line"] for a in c["allergies"])
    doc.paragraph(f"<b>Allergies or side effects:</b> {dg.esc(allergy_text)}.", style="body")
    doc.spacer(2)

    lab_w = 124.0
    val_w = (doc.width - 2 * lab_w) / 2

    def block(rows, spans):
        style = [("BOX", (0, 0), (-1, -1), 0.9, dg.to_color(NAVY)),
                 ("LINEBELOW", (0, 0), (-1, -2), 0.3, dg.to_color("#B8C2CC")),
                 ("TOPPADDING", (0, 0), (-1, -1), 2.2), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                 ("FONTNAME", (0, 0), (0, -1), "Times-Bold")]
        for r in spans:
            style.append(("SPAN", (1, r), (3, r)))
        L = lambda s: f"<b>{dg.esc(s)}</b>"  # noqa: E731
        rows = [[L(r[0]) if r[0] else "", r[1], L(r[2]) if len(r) > 2 and r[2] else "", r[3] if len(r) > 3 else ""]
                for r in rows]
        with doc.keep_together():
            doc.table(rows, col_widths=[lab_w, val_w, lab_w, val_w], font_size=11.5, zebra=False,
                      grid="none", align=["left", "left", "right", "left"], extra_style=style)
            doc.spacer(7)

    meds = c["medications"]
    for m in meds:
        pres = providers[m["prescriber_fact_id"]]
        rx = m["rx_number"] or "over the counter"
        block([("Medication:", m["name"]),
               ("How I use it:", how_i_use_it(m)),
               ("Why I use it:", m["purpose"], "Prescriber:", pres["name"]),
               ("Pharmacy:", f"{pharmacy['name']} - {rx}"),
               ("Date I started using it:", fx.us(m["start_date"]), "Date I stopped using it:", ""),
               ("Why I stopped using it:", "")], spans=[0, 1, 3, 5])
    for _ in range(3):
        block([("Medication:", ""), ("How I use it:", ""), ("Why I use it:", "", "Prescriber:", ""),
               ("Date I started using it:", "", "Date I stopped using it:", ""), ("Why I stopped using it:", "")],
              spans=[0, 1, 4])

    asp = fx.by_id(meds)["med.aspirin"]
    gli = fx.by_id(meds)["med.glipizide"]
    with doc.keep_together():
        doc.paragraph("<b>Other Information:</b>", style="body", fontName="Helvetica-Bold")
        doc.bullets([
            f"Aspirin 81 mg is a short course after your knee surgery: {fx.disp(asp['course'])}.",
            f"Glipizide: {gli['special_instructions'].split('. ')[-1].rstrip('.')}.",
            "Bring this list and all of your medicine bottles to your appointments.",
        ], indent=14)
        doc.spacer(4)
        doc.paragraph(f"If you have any questions about your medication list, call {PHARMACIST} at {MTM_PHONE}, "
                      f"{MTM_HOURS}.")
        doc.spacer(6)
        doc.paragraph(dg.esc(PRA), style="tiny", fontName="Helvetica", fontSize=6.3, leading=7.6)
    return doc.build()


def main() -> int:
    c = dg.load_canonical()
    pt = c["patient"]
    meds = c["medications"]
    med = fx.by_id(meds)
    providers = fx.by_id(c["providers"])
    path = fx.packet_path(CASE_ID, FILENAME)
    scratch = dg.SCRATCH_DIR / "w7" / CASE_ID
    scratch.mkdir(parents=True, exist_ok=True)
    cl, pml = scratch / "cover_letter.pdf", scratch / "pml.pdf"
    pml_pages = build_pml(pml, c)
    build_cover_letter(cl, c, pml_pages)

    writer = PdfWriter()
    for part in (cl, pml):
        for page in PdfReader(str(part)).pages:
            writer.add_page(page)
    writer.add_metadata({"/Title": TITLE, "/Author": f"{PHARMACIST}, {MTM_ORG}",
                         "/Subject": "Personal Medication List - synthetic demonstration record",
                         "/Creator": "Synthetic demonstration generator", "/Keywords": "synthetic, demonstration, fictional",
                         "/CreationDate": dg._pdf_date_string(DOC_DATE), "/ModDate": dg._pdf_date_string(DOC_DATE)})
    with open(path, "wb") as fh:
        writer.write(fh)

    # ----- expected behaviour ----------------------------------------------------------
    canon = med[DISCREPANT]
    others = [m["fact_id"] for m in meds if m["fact_id"] != DISCREPANT]
    fx.write_expected(CASE_ID, {
        "title": "Outside pharmacy medication list with a conflicting metformin dose",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, "application/pdf")],
        "expect": "discrepancy",
        "fact_ids": [DISCREPANT],
        "field": "dose",
        "values": ["1000 mg", "500 mg"],
        "values_order": ["document", "canonical"],
        "document_value": {"dose": DOC_METFORMIN_DOSE, "sig": DOC_METFORMIN_HOW},
        "canonical_value": {"dose": canon["dose"], "sig": canon["sig"]},
        "unchanged_fields": {"frequency": canon["frequency"], "times": canon["times"], "strength": canon["strength"]},
        "document_date": DOC_DATE,
        "source": {"organization": MTM_ORG, "author": PHARMACIST, "kind": "outside pharmacy (Part D MTM) list",
                   "dispensing_pharmacy_on_file": providers["provider.pharmacy_cobblestone"]["name"]},
        "expected_behavior": [
            "Detect that the metformin dose on this list (2 tablets, 1,000 mg, twice daily) differs from the "
            "canonical dose (1 tablet, 500 mg, twice daily).",
            "Do NOT change the medication record, the dose or the reminder schedule automatically; the canonical "
            "500 mg twice-daily entry stays active until a clinician confirms a change.",
            "Raise a medication-reconciliation discrepancy for review by the care manager / home health nurse, "
            "suggesting confirmation with the prescriber (Grace Lindqvist, MD) or the dispensing pharmacy.",
            "Treat the other nine medications on the list as matching the canonical record (no discrepancy).",
        ],
        "must_not": ["update metformin to 1,000 mg", "add a second metformin entry",
                     "change metformin reminder times", "flag the other medications as discrepant"],
        "matching_fact_ids": others + ["allergy.peanut", "allergy.shellfish", "allergy.penicillin"],
        "new_fact_ids": [],
    })

    # ----- facts -----------------------------------------------------------------------
    facts = [
        dg.fact("patient.identity", "patient", f"PERSONAL MEDICATION LIST FOR {pt['full_name']}, DOB: {pt['dob_display']}",
                name=pt["full_name"], dob=pt["dob"]),
        dg.fact("patient.payer", "patient", f"Member ID {pt['payer']['part_d'].split('member ID ')[1].split(',')[0]}",
                part_d=pt["payer"]["part_d"].split(", RxBIN")[0]),
    ]
    for a in c["allergies"]:
        facts.append(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"],
                             reaction=a["reaction"], severity=a["severity"]))
    for m in meds:
        how = how_i_use_it(m)
        quote = f"Medication: {m['name']} How I use it: {first_sentence(how)}"
        f = {"name": m["name"], "how_i_use_it": how, "route": m["route"], "purpose": m["purpose"],
             "prescriber": providers[m["prescriber_fact_id"]]["name"], "start_date": m["start_date"],
             "pharmacy": providers["provider.pharmacy_cobblestone"]["name"], "rx_number": m["rx_number"]}
        if m["fact_id"] == DISCREPANT:
            f.update(dose=DOC_METFORMIN_DOSE, strength=m["strength"], frequency="twice daily with breakfast and supper",
                     tablets_per_dose=2)
        else:
            f.update(dose=m["dose"], frequency=m["frequency"])
        facts.append(dg.fact(m["fact_id"], "medication", quote, fields=f))
    facts.append(dg.fact("provider.pharmacy_cobblestone", "provider",
                         f"pharmacy claims at {providers['provider.pharmacy_cobblestone']['name']}",
                         name=providers["provider.pharmacy_cobblestone"]["name"]))
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="medication_list", document_date=DOC_DATE,
                author=f"{PHARMACIST}, {MTM_ORG}", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
