"""Test case second_patient: private-duty agency Client Plan of Care for Harold J. Bishop.

SYNTHETIC demonstration record for a fictional patient (second patient). Facts come only
from fixtures/test-cases/second_patient/canonical.json. The agency (Juniper Lane Home Care
(Synthetic)), the care manager and two aides are SHARED with the primary patient; the
Saturday aide and the 12/10/2026 13:30 care-manager visit deliberately collide with Maya's
schedule (see expected.json "conflicts").
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _second_patient as sp  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "harold_plan_of_care"
PLUM, PLUM_ACCENT = "#4B3B6B", "#B3A3D1"


def main() -> int:
    c = sp.load()
    p = sp.plan(c, DOC_ID)
    pt = c["patient"]
    ag = c["agency"]
    prov = fx.by_id(c["providers"])
    cm = prov["provider.care_manager_bellamy"]
    cardio = prov["provider.cardiology_achterberg"]
    pcp = prov["provider.pcp_halvorsen"]
    cgs = fx.by_id(c["caregivers"])
    tasks = fx.by_id(c["care_tasks"])
    mon = fx.by_id(c["monitoring"])
    diet = fx.by_id(c["diet"])
    appts = fx.by_id(c["appointments"])
    safety = fx.by_id(c["safety_precautions"])
    func = fx.by_id(c["functional_status"])
    contacts = fx.by_id(c["contacts"])
    date = p["document_date"]

    path = fx.packet_path(sp.CASE_ID, p["filename"])
    street, rest = ag["address"].split(", Suite ")
    suite, city = rest.split(", ", 1)
    lh = dg.Letterhead(org=ag["name"], department="Private-Duty Home Care  |  Client Services",
                       address_lines=[f"{street}, Suite {suite}", city], phone=ag["phone"],
                       email="juniperlane.office@example.org", logo="house", color=PLUM, accent=PLUM_ACCENT,
                       style="classic")
    doc = dg.DocBuilder(path, title=p["title"], author=cm["name"], document_date=date, letterhead=lh,
                        running_header=sp.running_header(c, f"Client ID {pt['agency_client_id']}"),
                        footer_left=f"Client Plan of Care - {ag['name']}",
                        base_font="Helvetica", font_size=9.0, accent=PLUM, margins=(54, 54, 54, 58))
    doc.title_block("CLIENT PLAN OF CARE", subtitle="Private-duty home care service plan (non-medical)",
                    meta=[("Plan date", fx.us(date)), ("Service start", fx.us(ag["service_start"])),
                          ("Client ID", pt["agency_client_id"]), ("Care manager", cm["name"])])
    doc.label_values([
        ("Client", pt["full_name"]), ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("Address", pt["address"]["single_line"]), ("Home phone", pt["phone"]["home"]),
        ("Primary contact", f"{contacts['contact.eleanor_bishop']['name']} (wife)"),
        ("Code status", pt["code_status"]["value"] + " (MOLST on file)"),
    ], columns=1, label_width=96)

    doc.heading("Living Situation and Function", 2)
    doc.paragraph(dg.esc(pt["living_situation"]["summary"]))
    doc.paragraph(dg.esc(func["func.mobility"]["summary_line"]) + " " + dg.esc(func["func.bathing"]["summary_line"]))
    doc.paragraph(f"Diagnoses (per client and physicians): {', '.join(cd['name'] for cd in c['conditions'])}. "
                  f"Physicians: {pcp['name']} (primary care); {cardio['name']} (cardiology).", style="small")

    doc.heading("Services and Schedule", 2)
    doc.paragraph(dg.esc(ag["services"]) + ".")
    doc.bullets([dg.esc(fx.disp(cg["summary_line"])) for cg in c["caregivers"]], style="body_tight", indent=14)
    doc.paragraph("Visit changes require 48 hours' notice to the office. On-call line after hours: "
                  f"{ag['after_hours_on_call']}.", style="small")

    doc.heading("Tasks at Each Visit", 2)
    doc.bullets([dg.esc(t["summary_line"]) for t in c["care_tasks"]], style="body_tight", indent=14)

    doc.heading("Monitoring (done by Harold and Eleanor; aide reviews the log)", 2)
    doc.bullets([dg.esc(mon["monitor.daily_weight"]["summary_line"]),
                 dg.esc(mon["monitor.daily_weight"]["call_rule"]),
                 dg.esc(mon["monitor.bp_pulse"]["summary_line"])], style="body_tight", indent=14)

    doc.heading("Diet", 2)
    doc.bullets([dg.esc(diet["diet.sodium_2000"]["summary_line"]), dg.esc(diet["diet.fluid_limit"]["summary_line"])],
                style="body_tight", indent=14)

    doc.heading("Safety", 2)
    doc.bullets([dg.esc(safety["safety.heart_failure_signs"]["summary_line"]),
                 dg.esc(safety["safety.fall_risk"]["summary_line"])], style="body_tight", indent=14)

    with doc.keep_together():
        doc.heading("Upcoming Visits and Appointments", 2)
        doc.bullets([dg.esc(fx.disp(appts["appt.care_manager_visit"]["summary_line"])) +
                     f" ({cm['name']}, {appts['appt.care_manager_visit']['duration_minutes']} minutes)",
                     dg.esc(fx.disp(appts["appt.cardiology"]["summary_line"]))], style="body_tight", indent=14)

    doc.heading("Agreement", 2)
    doc.paragraph("This plan was reviewed with the client and his wife in the home. The plan is reviewed at each "
                  "supervisory visit and when needs change. Aides do not give medicines; they remind and record.",
                  style="small")
    doc.signature([
        {"label": "Client signature", "signature": "Harold J. Bishop", "name": pt["full_name"], "date": fx.us(date),
         "signature_font": "Handwriting"},
        {"label": "Care manager signature", "signature": cm["name"].split(",")[0], "name": cm["name"],
         "date": fx.us(date)},
    ], columns=2)
    pages = doc.build()

    sp.write_expected(c)
    hcm = appts["appt.care_manager_visit"]
    facts = [
        dg.fact("patient.identity", "patient", f"Client {pt['full_name']}", name=pt["full_name"], dob=pt["dob"],
                agency_client_id=pt["agency_client_id"]),
        dg.fact("patient.address", "patient", pt["address"]["single_line"], address=pt["address"]["single_line"]),
        dg.fact("patient.code_status", "patient", f"Code status {pt['code_status']['value']}",
                value=pt["code_status"]["value"]),
        dg.fact("patient.living_situation", "patient", pt["living_situation"]["summary"]),
        dg.fact("func.mobility", "functional_status", func["func.mobility"]["summary_line"]),
        dg.fact("agency.juniper_lane", "agency", f"On-call line after hours: {ag['after_hours_on_call']}",
                name=ag["name"], after_hours_on_call=ag["after_hours_on_call"], service_start=ag["service_start"]),
        dg.fact("provider.care_manager_bellamy", "provider", f"Care manager {cm['name']}", name=cm["name"]),
    ]
    for cg in c["caregivers"]:
        facts.append(dg.fact(cg["fact_id"], "caregiver", fx.disp(cg["summary_line"]), name=cg["name"],
                             days=cg["days"], start=cg["start"], end=cg["end"], start_date=cg["start_date"]))
    for t in c["care_tasks"]:
        facts.append(dg.fact(t["fact_id"], "care_task", t["summary_line"]))
    facts += [
        dg.fact("monitor.daily_weight", "monitoring", mon["monitor.daily_weight"]["summary_line"],
                times=mon["monitor.daily_weight"]["times"], call_rule=mon["monitor.daily_weight"]["call_rule"]),
        dg.fact("monitor.bp_pulse", "monitoring", mon["monitor.bp_pulse"]["summary_line"],
                times=mon["monitor.bp_pulse"]["times"]),
        dg.fact("diet.sodium_2000", "diet", diet["diet.sodium_2000"]["summary_line"]),
        dg.fact("diet.fluid_limit", "diet", diet["diet.fluid_limit"]["summary_line"]),
        dg.fact("safety.heart_failure_signs", "safety", "Call the cardiology office the same day for weight gain"),
        dg.fact("safety.fall_risk", "safety", safety["safety.fall_risk"]["summary_line"]),
        dg.fact("appt.care_manager_visit", "appointment", fx.disp(hcm["summary_line"]), date=hcm["date"],
                time=hcm["time"], duration_minutes=hcm["duration_minutes"], provider=cm["name"],
                location=hcm["location"]),
        dg.fact("appt.cardiology", "appointment", fx.disp(appts["appt.cardiology"]["summary_line"]),
                date=appts["appt.cardiology"]["date"], time=appts["appt.cardiology"]["time"]),
    ]
    sp.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
