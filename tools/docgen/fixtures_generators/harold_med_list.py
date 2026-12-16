"""Test case second_patient: primary care "Current Medication List" for Harold J. Bishop.

SYNTHETIC demonstration record for a fictional patient (second patient). Facts come only
from fixtures/test-cases/second_patient/canonical.json. Layout follows a typical
after-visit-summary medication list: patient banner, allergies, one block per medicine
with its directions, and a "when to take" grid.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _second_patient as sp  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "harold_med_list"
OLIVE, OLIVE_ACCENT = "#3D5A3A", "#A3BF8F"


def main() -> int:
    c = sp.load()
    p = sp.plan(c, DOC_ID)
    pt = c["patient"]
    prov = fx.by_id(c["providers"])
    pcp, cardio, pharm = prov["provider.pcp_halvorsen"], prov["provider.cardiology_achterberg"], prov["provider.pharmacy_marlowe"]
    meds = c["medications"]
    date = p["document_date"]

    path = fx.packet_path(sp.CASE_ID, p["filename"])
    street, city = pcp["address"].split(", ", 1)
    lh = dg.Letterhead(org=pcp["organization"], department="Family Medicine  |  After Visit Summary",
                       address_lines=[street, city], phone=pcp["phone"], fax=pcp["fax"],
                       logo="leaf", color=OLIVE, accent=OLIVE_ACCENT, style="classic")
    doc = dg.DocBuilder(path, title=p["title"], author=pcp["name"], document_date=date, letterhead=lh,
                        running_header=sp.running_header(c, f"Printed {fx.us(date)}"),
                        footer_left=f"Current Medication List - {pcp['organization']}",
                        base_font="Helvetica", font_size=9.0, accent=OLIVE, margins=(54, 54, 50, 56))
    doc.title_block("CURRENT MEDICATION LIST", subtitle="Keep this list with you and bring it to every visit",
                    meta=[("Printed", fx.us(date)), ("Provider", pcp["name"]), ("MRN", pt["mrn"])])
    doc.label_values([
        ("Patient", pt["full_name"]), ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("Address", pt["address"]["single_line"]), ("Pharmacy", f"{pharm['name']}, {pharm['phone']}"),
    ], columns=1, label_width=96)
    doc.heading("Allergies", 2)
    for a in c["allergies"]:
        doc.paragraph(dg.esc(a["summary_line"]), style="body_tight")
    doc.heading("Problem List", 2)
    for cd in c["conditions"]:
        doc.paragraph(dg.esc(f"{cd['name']} ({cd['icd10']})"), style="body_tight", spaceAfter=1.5)

    doc.heading("Your Medicines", 2)
    by_prescriber = {pf["fact_id"]: pf["name"] for pf in c["providers"]}
    for m in meds:
        with doc.keep_together():
            doc.paragraph(f"<b>{dg.esc(m['name'])}</b>" + ("  <font color='#7A5C00'>(as needed)</font>" if m["prn"] else ""),
                          style="body_tight", spaceAfter=0.5)
            doc.paragraph(dg.esc(m["sig"]), style="body_tight", leftIndent=12, spaceAfter=0.5)
            extra = f" {m['special_instructions']}" if m.get("special_instructions") else ""
            doc.paragraph(dg.esc(f"For: {m['purpose']}. Prescribed by {by_prescriber[m['prescriber_fact_id']]}.{extra}"),
                          style="small", leftIndent=12, spaceAfter=4, textColor=dg.to_color("#444444"))

    doc.heading("When to Take Your Medicines", 2)
    rows = []
    for m in meds:
        short = m["name"].replace(" tablet", "")
        rows.append([short, "X" if "08:00" in m["times"] else "", "X" if "20:00" in m["times"] else "",
                     "As needed" if m["prn"] else ""])
    doc.table(rows, header=["Medicine", "Morning 8 AM", "Evening 8 PM", "Other"], col_widths=[0.46, 0.17, 0.17, 0.20],
              font_size=8.2, align=["left", "center", "center", "center"])
    doc.spacer(3)
    doc.paragraph("<b>Important:</b> Do not take ibuprofen (Advil, Motrin) or naproxen (Aleve) while on apixaban. Ask "
                  "the pharmacist before starting any new medicine, vitamin or supplement.", style="small")
    doc.paragraph(f"Heart medicines are managed by {cardio['name']}, {cardio['organization']}, {cardio['phone']}. "
                  f"Questions about this list: call {pcp['organization']} at {pcp['phone']}.", style="small")
    pages = doc.build()

    sp.write_expected(c)
    facts = [
        dg.fact("patient.identity", "patient", f"Patient {pt['full_name']} Date of birth {pt['dob_display']} (age {pt['age']})",
                name=pt["full_name"], dob=pt["dob"], mrn=pt["mrn"]),
        dg.fact("patient.address", "patient", pt["address"]["single_line"], address=pt["address"]["single_line"]),
        dg.fact("provider.pcp_halvorsen", "provider", f"Provider {pcp['name']}", name=pcp["name"]),
        dg.fact("provider.cardiology_achterberg", "provider", f"Heart medicines are managed by {cardio['name']}",
                name=cardio["name"], phone=cardio["phone"]),
        dg.fact("provider.pharmacy_marlowe", "provider", f"{pharm['name']}, {pharm['phone']}", name=pharm["name"],
                phone=pharm["phone"]),
    ]
    for a in c["allergies"]:
        facts.append(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"],
                             reaction=a["reaction"], severity=a["severity"]))
    for cd in c["conditions"]:
        facts.append(dg.fact(cd["fact_id"], "condition", f"{cd['name']} ({cd['icd10']})", name=cd["name"],
                             icd10=cd["icd10"]))
    for m in meds:
        facts.append(dg.fact(m["fact_id"], "medication", m["sig"], name=m["name"], dose=m["dose"],
                             route=m["route"], frequency=m["frequency"], times=m["times"], prn=m["prn"]))
    sp.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
