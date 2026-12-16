"""Test case second_patient: Emergency Information Sheet for Harold J. Bishop.

SYNTHETIC demonstration record for a fictional patient (second patient). One-page
"post on the refrigerator" sheet in the style of File of Life / Vial of Life emergency
forms: code status first, then conditions, allergies, medicines, contacts and physicians.
Facts come only from fixtures/test-cases/second_patient/canonical.json. Harold is DNR/DNI;
the primary patient (Maya) is Full Code - the app must keep them separate.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _second_patient as sp  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "harold_emergency_sheet"
RED, RED_ACCENT = "#9B1C1C", "#E8A0A0"


def main() -> int:
    c = sp.load()
    p = sp.plan(c, DOC_ID)
    pt = c["patient"]
    ag = c["agency"]
    prov = fx.by_id(c["providers"])
    cm = prov["provider.care_manager_bellamy"]
    cardio, pcp = prov["provider.cardiology_achterberg"], prov["provider.pcp_halvorsen"]
    hosp = prov["provider.hospital_mystic_harbor"]
    contacts = fx.by_id(c["contacts"])
    el, tom = contacts["contact.eleanor_bishop"], contacts["contact.thomas_bishop"]
    adv = fx.by_id(c["advance_directives"])
    safety = fx.by_id(c["safety_precautions"])
    date = p["document_date"]

    path = fx.packet_path(sp.CASE_ID, p["filename"])
    street, rest = ag["address"].split(", Suite ")
    suite, city = rest.split(", ", 1)
    lh = dg.Letterhead(org=ag["name"], department="Client Emergency Information  |  Post on the refrigerator",
                       address_lines=[f"{street}, Suite {suite}, {city}"], phone=ag["phone"],
                       logo="cross", color=RED, accent=RED_ACCENT, style="band")
    doc = dg.DocBuilder(path, title=p["title"], author=cm["name"], document_date=date, letterhead=lh,
                        footer_left=f"Emergency Information - {pt['full_name']} - updated {fx.us(date)}",
                        base_font="Helvetica", font_size=9.0, accent=RED, margins=(46, 46, 46, 56))
    doc.title_block("EMERGENCY INFORMATION", subtitle="For EMS / 911 responders and substitute caregivers",
                    meta=[("Updated", fx.us(date)), ("Client ID", pt["agency_client_id"])])
    doc.label_values([
        ("Name", pt["full_name"]), ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("Address", pt["address"]["single_line"]), ("Home phone", pt["phone"]["home"]),
        ("Sex", pt["sex"]), ("Language", pt["language"]),
    ], columns=1, label_width=90)
    doc.note(f"<b>CODE STATUS: {dg.esc(pt['code_status']['value'])}</b> - "
             + dg.esc(fx.disp(adv["advance.molst"]["summary_line"])), title=None, tone="warning")

    doc.heading("Medical Conditions", 2)
    for cd in c["conditions"]:
        doc.paragraph(dg.esc(f"{cd['name']} ({cd['icd10']})"), style="body_tight", spaceAfter=1)
    doc.heading("Allergies", 2)
    for a in c["allergies"]:
        doc.paragraph("<b>" + dg.esc(a["summary_line"]) + "</b>", style="body_tight")

    doc.heading("Current Medicines (pill packs on the kitchen counter)", 2)
    for m in c["medications"]:
        doc.paragraph(f"<b>{dg.esc(m['name'])}</b> - {dg.esc(m['sig'])}", style="body_tight", spaceAfter=1.5)
    doc.paragraph("<b>Blood thinner:</b> " + dg.esc(safety["safety.bleeding_apixaban"]["summary_line"].split(": ", 1)[1]),
                  style="small")

    doc.heading("Emergency Contacts", 2)
    doc.table([
        ["1", el["name"], el["relationship"], f"home {el['phone_home']}  |  mobile {el['phone_mobile']}"],
        ["2", tom["name"], tom["relationship"], f"mobile {tom['phone_mobile']}"],
        ["3", cm["name"], "Agency care manager", f"{cm['phone']}  |  after hours {ag['after_hours_on_call']}"],
    ], header=["#", "Name", "Relationship", "Phone"], col_widths=[0.04, 0.2, 0.33, 0.43], font_size=8.4)
    doc.paragraph(dg.esc(adv["advance.health_care_proxy"]["summary_line"]), style="small")

    doc.heading("Physicians and Hospital", 2)
    doc.table([
        ["Cardiology", f"{cardio['name']}, {cardio['organization']}", cardio["phone"]],
        ["Primary care", f"{pcp['name']}, {pcp['organization']}", pcp["phone"]],
        ["Preferred hospital", f"{hosp['name']}, {hosp['address']}", hosp["phone"]],
    ], header=["Role", "Name", "Phone"], col_widths=[0.18, 0.64, 0.18], font_size=8.4, bold_first_col=True)
    pages = doc.build()

    sp.write_expected(c)
    facts = [
        dg.fact("patient.identity", "patient", f"Name {pt['full_name']}", name=pt["full_name"], dob=pt["dob"]),
        dg.fact("patient.address", "patient", pt["address"]["single_line"], address=pt["address"]["single_line"]),
        dg.fact("patient.phone", "patient", f"Home phone {pt['phone']['home']}", home=pt["phone"]["home"]),
        dg.fact("patient.code_status", "patient", f"CODE STATUS: {pt['code_status']['value']}",
                value=pt["code_status"]["value"]),
        dg.fact("advance.molst", "advance_directive", fx.disp(adv["advance.molst"]["summary_line"]),
                signed="2026-09-15", orders="DNR/DNI; transfer to hospital acceptable"),
        dg.fact("advance.health_care_proxy", "advance_directive", adv["advance.health_care_proxy"]["summary_line"],
                agent=tom["name"]),
        dg.fact("contact.eleanor_bishop", "contact", f"{el['name']} {el['relationship']}", name=el["name"],
                phone_home=el["phone_home"], phone_mobile=el["phone_mobile"]),
        dg.fact("contact.thomas_bishop", "contact", f"{tom['name']} {tom['relationship']}", name=tom["name"],
                phone_mobile=tom["phone_mobile"]),
        dg.fact("provider.cardiology_achterberg", "provider", f"{cardio['name']}, {cardio['organization']}",
                name=cardio["name"], phone=cardio["phone"]),
        dg.fact("provider.pcp_halvorsen", "provider", f"{pcp['name']}, {pcp['organization']}", name=pcp["name"],
                phone=pcp["phone"]),
        dg.fact("provider.hospital_mystic_harbor", "provider", f"{hosp['name']}, {hosp['address']}",
                name=hosp["name"], phone=hosp["phone"]),
        dg.fact("safety.bleeding_apixaban", "safety", "report nosebleeds that do not stop, blood in urine or stool"),
        dg.fact("agency.juniper_lane", "agency", f"after hours {ag['after_hours_on_call']}", name=ag["name"]),
    ]
    for cd in c["conditions"]:
        facts.append(dg.fact(cd["fact_id"], "condition", f"{cd['name']} ({cd['icd10']})", name=cd["name"],
                             icd10=cd["icd10"]))
    for a in c["allergies"]:
        facts.append(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"]))
    for m in c["medications"]:
        facts.append(dg.fact(m["fact_id"], "medication", f"{m['name']} - {m['sig']}", name=m["name"],
                             dose=m["dose"], frequency=m["frequency"], times=m["times"], prn=m["prn"]))
    sp.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
