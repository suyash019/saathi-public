"""client_intake: Juniper Lane Home Care (Synthetic) client intake / admission form (typed PDF).

Private-duty home care intake completed by the RN care manager on the intake call
(2026-11-16): demographics, living arrangement, contacts, healthcare team, medical history,
allergies, diet, functional status, advance directives, services requested, schedule,
preferences and payer. Every patient fact comes from canonical/maya.json.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import docgen as dg  # noqa: E402
import _w4_common as w4  # noqa: E402

DOC_ID = "client_intake"


def plan_entry(c: dict) -> dict:
    return next(x for x in c["documents"] if x["doc_id"] == DOC_ID)


def main() -> int:
    c = dg.load_canonical()
    ix = w4.index(c)
    plan = plan_entry(c)
    date = plan["document_date"]
    p = c["patient"]
    ag = c["agency"]
    terms = ag["service_terms"]
    interim = ag["interim_service"]
    cm = ix["provider.care_manager_bellamy"]
    author = plan["author_person"]
    path = dg.packet_path(plan["filename"])

    doc = dg.DocBuilder(
        path, title="Client Intake Form", author=f"{author}, {ag['name']}",
        subject="Client intake / admission form - private-duty home care", document_date=date,
        letterhead=w4.agency_letterhead(c, department="Client Intake and Admissions"),
        running_header=w4.running_header(c), footer_left="JLHC Form CI-100  Client Intake (Rev. 03/2026)",
        margins=(50, 50, 54, 60), font_size=9)
    W = doc.width
    facts: list[dict] = []
    F = facts.append

    doc.title_block(
        "CLIENT INTAKE FORM",
        subtitle="New client intake and admission - private-duty (non-medical) home care",
        meta=[("Intake date", w4.d(date)), ("Client ID", ag["client_id"]),
              ("Intake method", "Telephone intake"), ("Completed by", author)])
    doc.paragraph("Information provided by: Maya R. Ellison (client) and Leah M. Park (daughter). "
                  "Confidential client information - store in the client binder and agency record.",
                  style="small")
    # Reason for the request, restated only from canonical dates and service terms.
    doc.label_values([
        ("Reason for request",
         f"Recovering at home after right total knee arthroplasty on {w4.d(c['meta']['key_dates']['surgery_right_tka'])} "
         f"(discharged {w4.d(c['meta']['key_dates']['hospital_discharge'])}). Daughter Leah returns home on "
         f"{w4.d(c['meta']['key_dates']['daughter_departs'])}; family requests interim hourly personal care from "
         f"{w4.d(interim['start'])} and a live-in caregiver from Monday {w4.d(terms['live_in_start'])}."),
    ], columns=1, label_width=112)

    # ------------------------------------------------------------------ 1. client
    w4.section(doc, "1. CLIENT INFORMATION")
    hw = p["height_weight"]
    ph = p["phone"]
    addr = p["address"]
    parts = p["legal_name"].split()
    legal_lfm = f"{parts[-1]}, {' '.join(parts[:-1])}"
    doc.label_values([
        ("Legal name (last, first, middle)", legal_lfm, 2),
        ("Preferred name", p["preferred_name"]), ("Date of birth", p["dob_display"]),
        ("Age", str(p["age"])), ("Sex", p["sex"]), ("Pronouns", p["pronouns"]),
        ("Marital status", p["marital_status"]),
        ("Primary language", p["language"]), ("Interpreter needed", "No" if not p["interpreter_needed"] else "Yes"),
        ("Religion", p["religion"]), ("Occupation", p["occupation"]),
        ("Home address", addr["single_line"], 2), ("County", addr["county"]),
        ("Hospital MRN", p["mrn"]),
        ("Home phone", ph["home"]), ("Mobile phone", ph["mobile"]), ("Email", ph["email"], 2),
        ("Height", hw["height"]), ("Weight", hw["weight"]), ("Weight date", w4.d(hw["weight_date"])),
        ("BMI", str(hw["bmi"])),
        ("Home health record no.", p["other_identifiers"]["home_health_record_no"]),
        ("Pharmacy patient ID", p["other_identifiers"]["pharmacy_patient_id"]),
        ("Agency client ID", p["other_identifiers"]["agency_client_id"]),
        ("MRN issued by", "Wrenfield Regional (Synthetic)"),
    ], columns=4, style="stacked")
    F(dg.fact("patient.identity", "patient",
              f"{legal_lfm} {p['preferred_name']} {p['dob_display']}",
              legal_name=p["legal_name"], preferred_name=p["preferred_name"], dob=p["dob"]))
    F(dg.fact("patient.address", "patient", addr["single_line"], street=addr["street"], city=addr["city"],
              state=addr["state"], zip=addr["zip"], county=addr["county"]))
    F(dg.fact("patient.phone", "patient", f"{ph['home']} {ph['mobile']} {ph['email']}",
              home=ph["home"], mobile=ph["mobile"], email=ph["email"]))
    F(dg.fact("patient.height_weight", "patient",
              f"{hw['height']} {hw['weight']} {w4.d(hw['weight_date'])} {hw['bmi']}",
              height=hw["height"], weight=hw["weight"], weight_date=hw["weight_date"], bmi=hw["bmi"]))

    # ------------------------------------------------------------------ 2. living
    w4.section(doc, "2. LIVING ARRANGEMENT AND HOME")
    ls = p["living_situation"]
    doc.checkboxes(["Alone", "With spouse/partner", "With family", "With others", "Assisted living"],
                   prompt="Living arrangement before surgery:", selected=["Alone"])
    doc.checkboxes(["Single-family house", "Apartment/condo", "Senior housing", "Other"],
                   prompt="Residence type:", selected=["Single-family house"])
    living_text = ("Lives independently in her own single-family home in Arlington, MA. Before surgery she "
                   "lived alone and was fully independent. Daughter Leah is staying with her from discharge on "
                   f"{w4.d('2026-11-12')} through {w4.d('2026-11-29')}.")
    steps = ix["safety.home_steps"]
    ruth = ix["contact.ruth_okafor"]
    doc.label_values([
        ("Living situation", living_text),
        ("Home type", addr["home_type"]),
        ("Cross streets (EMS)", addr["cross_street_for_ems"]),
        ("Entrances and steps", steps["summary_line"]),
        ("Planned sleeping", ls["sleeping_arrangement"]),
        ("Pets", ls["pets"]),
        ("Spare key", f"Neighbor {ruth['name']} (51 Quillfeather Lane) keeps a spare house key"),
    ], columns=1, label_width=112)
    F(dg.fact("patient.living_situation", "patient",
              "Lives independently in her own single-family home in Arlington, MA. Before surgery she lived alone "
              "and was fully independent.",
              lived_alone_before_surgery=True, home_type=addr["home_type"],
              daughter_stay=f"{w4.d('2026-11-12')} through {w4.d('2026-11-29')}", pets=ls["pets"]))
    F(dg.fact("safety.home_steps", "safety", steps["summary_line"], summary=steps["summary_line"]))

    # ------------------------------------------------------------------ 3. contacts
    w4.section(doc, "3. EMERGENCY CONTACTS AND RESPONSIBLE PARTY")
    leah, dan = ix["contact.leah_park"], ix["contact.daniel_park"]
    widths = [16, 66, 184, 62, W - 328]
    w4.check_fit("contacts.relationship", [leah["relationship"], ruth["relationship"], dan["relationship"]],
                 widths[2], 8)
    rows = [
        ["1", leah["name"], leah["relationship"], leah["phone_mobile"],
         f"Work {leah['phone_work']}; {leah['email']}; {leah['address']}"],
        ["2", ruth["name"], ruth["relationship"], ruth["phone_mobile"],
         f"Home {ruth['phone_home']}; {ruth['email']}; {ruth['availability'].lower()}"],
        ["3", dan["name"], dan["relationship"], dan["phone_mobile"], f"{dan['email']}; {dan['address']}"],
    ]
    doc.table(rows, header=["#", "Name", "Relationship", "Phone", "Other phone / email / address"],
              col_widths=widths)
    doc.paragraph("Leah M. Park is authorized to receive health information and is the billing contact. "
                  "Leah lives out of state (Eastern time) and is available any time for emergencies.",
                  style="small")
    F(dg.fact("contact.leah_park", "contact", f"1 {leah['name']} {leah['relationship']} {leah['phone_mobile']}",
              name=leah["name"], relationship=leah["relationship"], phone_mobile=leah["phone_mobile"],
              phone_work=leah["phone_work"], email=leah["email"], priority=1))
    F(dg.fact("contact.ruth_okafor", "contact", f"2 {ruth['name']} {ruth['relationship']} {ruth['phone_mobile']}",
              name=ruth["name"], relationship=ruth["relationship"], phone_mobile=ruth["phone_mobile"],
              phone_home=ruth["phone_home"], priority=2))
    F(dg.fact("contact.daniel_park", "contact", f"3 {dan['name']} {dan['relationship']} {dan['phone_mobile']}",
              name=dan["name"], relationship=dan["relationship"], phone_mobile=dan["phone_mobile"], priority=3))

    # ------------------------------------------------------------------ 4. healthcare team
    w4.section(doc, "4. HEALTHCARE TEAM")
    pcp, orth = ix["provider.pcp_lindqvist"], ix["provider.ortho_feldhaus"]
    hh, rx, hosp = ix["provider.home_health_thistlewood"], ix["provider.pharmacy_cobblestone"], ix["provider.hospital_wrenfield"]
    team = [
        ("Primary care physician", pcp["name"], pcp["phone"],
         f"{pcp['organization']}, {pcp['address']}; fax {pcp['fax']}; after hours {pcp['after_hours']}"),
        ("Orthopedic surgeon", orth["name"], orth["phone"],
         f"{orth['organization']}, {orth['address']}; after hours {orth['after_hours']}"),
        ("Home health agency", hh["name"], hh["phone"],
         f"Skilled nursing and physical therapy; 24-hour nurse line {hh['after_hours']}; {hh['address']}"),
        ("Pharmacy", rx["name"], rx["phone"], f"{rx['address']}; refill line {rx['refill_line']}"),
        ("Preferred hospital", hosp["name"], hosp["phone"], f"{hosp['address']}; MRN {p['mrn']}"),
    ]
    widths = [94, 182, 62, W - 338]
    w4.check_fit("team.role", [t[0] for t in team], widths[0], 8)
    w4.check_fit("team.name", [t[1] for t in team], widths[1], 8)
    doc.table([list(t) for t in team], header=["Role", "Name", "Phone", "Organization / address / other"],
              col_widths=widths)
    for fid, t in zip(["provider.pcp_lindqvist", "provider.ortho_feldhaus", "provider.home_health_thistlewood",
                       "provider.pharmacy_cobblestone", "provider.hospital_wrenfield"], team):
        F(dg.fact(fid, "provider", f"{t[0]} {t[1]} {t[2]}", role=t[0], name=t[1], phone=t[2]))

    # ------------------------------------------------------------------ 5. medical history
    w4.section(doc, "5. MEDICAL HISTORY")
    doc.heading("Diagnoses", 3)
    cond_rows = []
    widths = [206, 108, 52, W - 366]
    for cd in c["conditions"]:
        icd = cd["icd10"] if isinstance(cd["icd10"], str) else ", ".join(cd["icd10"])
        onset = w4.d(cd["onset"]) if len(cd["onset"]) == 10 else cd["onset"]
        status = cd["status"]
        if cd["fact_id"] == "condition.oa":
            status += " - " + w4.us(cd["notes"])
        elif cd["fact_id"] == "condition.postop_anemia":
            status += " - " + w4.us(cd["management"])
        cond_rows.append([cd["name"], icd, onset, status])
        w4.check_fit("dx", [cd["name"]], widths[0], 8)
        w4.check_fit("icd", [icd], widths[1], 8)
        F(dg.fact(cd["fact_id"], "condition", f"{cd['name']} {icd} {onset}",
                  name=cd["name"], icd10=cd["icd10"], onset=cd["onset"], status=cd["status"]))
    doc.table(cond_rows, header=["Diagnosis", "ICD-10", "Onset", "Status / notes"], col_widths=widths)

    tka, course = ix["history.right_tka"], ix["history.hospital_course"]
    imm = ix["history.immunizations"]
    imm_text = "; ".join(w4.us(i) for i in imm["items"])
    tka_text = (f"Right total knee arthroplasty (cemented) on {w4.d(tka['date'])} for end-stage primary "
                f"osteoarthritis of the right knee - {orth['name']}, {hosp['name']}; spinal anesthesia with right "
                "adductor canal block; no complications.")
    course_text = (f"Admitted {w4.d(course['admit_date'])}, discharged {w4.d(course['discharge_date'])} "
                   f"({course['length_of_stay_days']} days); uncomplicated course. Discharged home with home health "
                   f"skilled nursing and physical therapy ({hh['name']}).")
    doc.spacer(4)
    doc.label_values([
        ("Recent surgery", tka_text),
        ("Hospital stay", course_text),
        ("Immunizations", imm_text),
        ("Current medications", "Copy of the hospital discharge medication list (11/12/2026) attached. Maya takes "
                                "her own medicines from the weekly organizer filled by the home health nurse. "
                                "Medication review at the in-home assessment."),
    ], columns=1, label_width=112)
    F(dg.fact("history.right_tka", "history", f"Right total knee arthroplasty (cemented) on {w4.d(tka['date'])}",
              procedure=tka["procedure"], date=tka["date"], surgeon=orth["name"], facility=hosp["name"],
              complications="None"))
    F(dg.fact("history.hospital_course", "history",
              f"Admitted {w4.d(course['admit_date'])}, discharged {w4.d(course['discharge_date'])} "
              f"({course['length_of_stay_days']} days); uncomplicated course.",
              admit_date=course["admit_date"], discharge_date=course["discharge_date"],
              length_of_stay_days=course["length_of_stay_days"], disposition=course["disposition"]))
    F(dg.fact("history.immunizations", "history", "; ".join(w4.us(i) for i in imm["items"][:3]),
              items=imm["items"]))

    doc.heading("Allergies", 3)
    al_rows = []
    for a in c["allergies"]:
        reaction = a["reaction"]
        if a.get("notes"):
            reaction += "; " + w4.us(a["notes"]).lower()[0] + w4.us(a["notes"])[1:]
        al_rows.append([a["allergen"], a["type"].capitalize(), a["severity"], reaction])
        first = a["reaction"].split(" in 19")[0].split(" (2009)")[0]
        F(dg.fact(a["fact_id"], "allergy", f"{a['allergen']} {a['type'].capitalize()} {a['severity']} {first}",
                  allergen=a["allergen"], type=a["type"], severity=a["severity"], reaction=a["reaction"]))
    doc.table(al_rows, header=["Allergen", "Type", "Severity", "Reaction / history"],
              col_widths=[70, 62, 58, W - 190])

    diets = [ix["diet.consistent_carb"], ix["diet.sodium_2000"], ix["diet.peanut_free"], ix["diet.shellfish_free"]]
    with doc.keep_together():
        doc.heading("Diet orders", 3)
        doc.label_values([
            ("Consistent carbohydrate", diets[0]["summary_line"]),
            ("Sodium restriction", diets[1]["summary_line"]),
            ("Peanut-free", diets[2]["summary_line"]),
            ("Shellfish-free", diets[3]["summary_line"]),
        ], columns=1, label_width=112)
    F(dg.fact("diet.consistent_carb", "diet", diets[0]["summary_line"], meal_carb_g="45-60", snack_carb_g="15-20",
              snacks_per_day=2))
    F(dg.fact("diet.sodium_2000", "diet", diets[1]["summary_line"], limit_mg_per_day=2000))
    F(dg.fact("diet.peanut_free", "diet", diets[2]["summary_line"], restriction="peanut-free"))
    F(dg.fact("diet.shellfish_free", "diet", diets[3]["summary_line"], restriction="shellfish-free"))

    # ------------------------------------------------------------------ 6. function
    w4.section(doc, "6. FUNCTIONAL STATUS AND COMMUNICATION")
    fs = c["functional_status"]
    mob, cog = fs["mobility"], fs["cognition"]
    doc.label_values([
        ("Mobility", mob["summary_line"]),
        ("Cognition", w4.us(cog["summary_line"])),
        ("Communication", fs["communication"]["summary_line"]),
        ("Hearing", fs["hearing"]["summary_line"]),
        ("Vision", w4.us(fs["vision"]["summary_line"])),
        ("ADL help reported", "Bathing (shower transfers, lower legs and feet) and lower-body dressing. Full Katz ADL "
                              "and Lawton IADL assessment at the in-home visit."),
    ], columns=1, label_width=112)
    doc.spacer(3)
    doc.checkboxes([("Rolling walker", True), ("Shower chair", True), ("Raised toilet seat with arms", True),
                    ("Grab bars", True), ("Reacher", True), ("Sock aid", True), ("Medical alert pendant", True),
                    ("Hospital bed", False), ("Wheelchair", False), ("Cane", False)],
                   prompt="Equipment in the home:")
    F(dg.fact("func.mobility", "functional_status", mob["summary_line"], device=mob["device"],
              transfers=mob["transfers"], stairs=mob["stairs"], weight_bearing="as tolerated, right leg"))
    F(dg.fact("func.cognition", "functional_status", w4.us(cog["summary_line"]), status="Cognitively intact",
              mini_cog="5 of 5", mini_cog_date="2026-11-13"))

    # ------------------------------------------------------------------ 7. advance directives
    w4.section(doc, "7. ADVANCE DIRECTIVES AND CODE STATUS")
    cs = p["code_status"]
    hcp = c["advance_directives"]["health_care_proxy"]
    poa = c["advance_directives"]["durable_power_of_attorney"]
    molst = c["advance_directives"]["molst"]
    code_text = f"{cs['value']} - {w4.us(cs['detail'])}"
    poa_text = f"{poa['agent']} - financial matters only (not health care); executed {w4.d(poa['executed_date'])}"
    doc.checkboxes([("Health care proxy", True), ("MOLST", True), ("Durable power of attorney", True),
                    ("Living will", False), ("Guardian", False)], prompt="Documents in place:")
    doc.label_values([
        ("Code status", code_text),
        ("Health care proxy", f"{hcp['summary_line']} Signed {w4.d(hcp['executed_date'])} ({hcp['form']}); "
                              "replaces the earlier 2009 proxy."),
        ("Durable POA", poa_text),
        ("Where documents are kept", f"Health care proxy original: {hcp['original_location'].lower()}. "
                                     f"MOLST: {molst['location'].split(';')[0].lower()}."),
    ], columns=1, label_width=112)
    F(dg.fact("patient.code_status", "patient", code_text.split(" (MOLST")[0], value=cs["value"],
              detail=cs["detail"], molst_signed="2026-10-27"))
    F(dg.fact("advance.health_care_proxy", "advance_directive", hcp["summary_line"], agent=hcp["agent"],
              agent_phone="919-555-0143", alternate_agent=hcp["alternate_agent"],
              executed_date=hcp["executed_date"]))
    F(dg.fact("advance.durable_poa", "advance_directive", poa_text, agent=poa["agent"], scope=poa["scope"],
              executed_date=poa["executed_date"]))

    # ------------------------------------------------------------------ 8. services
    w4.section(doc, "8. SERVICES REQUESTED AND SCHEDULE")
    doc.checkboxes([("Personal care", True), ("Companionship", True), ("Homemaking", True),
                    ("Meal preparation", True), ("Medication reminders", True), ("Exercise assistance", True),
                    ("Escort / transportation", True), ("Overnight awake care", False), ("Respite only", False)],
                   prompt="Services requested:")
    rates = (f"{terms['rate_live_in']}; {terms['rate_hourly']}; holidays {terms['holiday_rate']}; "
             f"mileage {terms['mileage']}")
    doc.label_values([
        ("Services", terms["services"]),
        ("Schedule requested", w4.us(terms["schedule"])),
        ("Interim visits", w4.us(interim["summary"])),
        ("Live-in start", f"Monday {w4.d(terms['live_in_start'])} at 07:00 (daughter departs {w4.d('2026-11-29')})"),
        ("Rates quoted", rates),
        ("Notice", f"{terms['change_notice']}; termination: {terms['termination_notice']}"),
        ("Next step", f"In-home RN needs assessment and service agreement on {w4.d('2026-11-17')} "
                      f"({cm['name']}, Care Manager)"),
    ], columns=1, label_width=112)
    F(dg.fact("agency.service_terms", "agency", terms["services"], services=terms["services"],
              schedule=terms["schedule"], rate_live_in=terms["rate_live_in"], rate_hourly=terms["rate_hourly"],
              live_in_start=terms["live_in_start"]))
    F(dg.fact("agency.interim_hourly_service", "agency", w4.us(interim["summary"]).split(" (no visit")[0],
              schedule=interim["schedule"], start=interim["start"], end=interim["end"]))

    # ------------------------------------------------------------------ 9. preferences
    w4.section(doc, "9. DAILY ROUTINE AND PREFERENCES")
    prefs = [ix["pref.name"], ix["pref.communication"], ix["pref.decision_making"]]
    rts = [ix["routine.wake"], ix["routine.bedtime"]]
    w4.bullets(doc, [prefs[0]["summary_line"], prefs[1]["summary_line"], prefs[2]["summary_line"],
                 f"Routine: {rts[0]['summary_line']} {rts[1]['summary_line']}"], style="small")
    F(dg.fact("pref.name", "preference", prefs[0]["summary_line"], preferred_name="Maya"))
    F(dg.fact("pref.decision_making", "preference", prefs[2]["summary_line"]))
    F(dg.fact("routine.wake", "routine", rts[0]["summary_line"], time="07:00"))

    # ------------------------------------------------------------------ 10. payer
    w4.section(doc, "10. PAYER AND BILLING")
    pay = p["payer"]
    doc.checkboxes([("Private pay", True), ("Long-term care insurance", False), ("MassHealth", False),
                    ("VA benefits", False), ("Other", False)],
                   prompt="Payment source for agency services:")
    primary = f"{pay['primary']} - Medicare number {pay['medicare_number']}"
    doc.label_values([
        ("Primary insurance", primary),
        ("Medicare supplement", pay["supplement"]),
        ("Part D plan", pay["part_d"]),
        ("Home health coverage", pay["home_health_coverage"]),
        ("Private-duty services", pay["private_duty_care"]),
        ("Billing", terms["billing"]),
    ], columns=1, label_width=112)
    F(dg.fact("patient.payer", "patient", primary, primary=pay["primary"], medicare_number=pay["medicare_number"],
              supplement=pay["supplement"], part_d=pay["part_d"], private_duty_care=pay["private_duty_care"]))

    # ------------------------------------------------------------------ signatures / office use
    with doc.keep_together():
        doc.heading("INTAKE ATTESTATION AND OFFICE USE", 2)
        doc.paragraph("Information above was obtained by telephone from the client and her daughter and will be "
                      "confirmed with the client at the in-home assessment. Synthetic demonstration record.",
                      style="small")
        doc.label_values([("Client ID assigned", ag["client_id"]), ("Care manager", cm["name"]),
                          ("Assessment visit", w4.d("2026-11-17")), ("Care manager phone", cm["phone"])],
                         columns=2)
        doc.signature([{"label": "Intake completed by (RN Care Manager)", "signature": "Monique Bellamy RN",
                        "name": f"{author}, Care Manager", "date": w4.d(date)},
                       {"label": "Reviewed by (Client Services Director)", "signature": None,
                        "name": "", "date": None}], columns=2)

    n = doc.build()
    print(f"built {path.name}: {n} pages")
    dg.preview_png(path, dg.SCRATCH_DIR / "w4" / f"{DOC_ID}_p1.png", dpi=80)
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=plan["category"], document_date=date,
                author=f"{author}, {ag['name']}", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
