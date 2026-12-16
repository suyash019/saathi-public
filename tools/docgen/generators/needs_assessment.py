"""needs_assessment: RN care manager initial in-home needs assessment (typed PDF).

Juniper Lane Home Care (Synthetic), visit 2026-11-17 by Monique Bellamy, RN: narrative plus
checklists for cognition, communication, mobility, falls (Morse Fall Scale structure), home
safety, skin, nutrition, monitoring, ADL/IADL needs, routines and preferences, caregiver
support and recommended services/hours. A dated addendum (2026-11-25, the day of the
client-specific caregiver training) records the skin status after staple removal, which the
canonical profile dates 2026-11-23. Every patient fact comes from canonical/maya.json.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import docgen as dg  # noqa: E402
import _w4_common as w4  # noqa: E402
from reportlab.lib import colors  # noqa: E402

DOC_ID = "needs_assessment"


def cb_cell(options, size=8.0):
    """Inline checkbox group used inside a table cell."""
    return [dg.CheckboxGroup([(lbl, chk) for lbl, chk in options], size=size, gap=8)]


def main() -> int:
    c = dg.load_canonical()
    ix = w4.index(c)
    plan = next(x for x in c["documents"] if x["doc_id"] == DOC_ID)
    date = plan["document_date"]
    p = c["patient"]
    ag = c["agency"]
    fs = c["functional_status"]
    terms = ag["service_terms"]
    interim = ag["interim_service"]
    cg = c["caregiver"]
    author = plan["author_person"]
    path = dg.packet_path(plan["filename"])

    doc = dg.DocBuilder(
        path, title="Initial Needs Assessment", author=f"{author}, {ag['name']}",
        subject="RN care manager initial in-home needs assessment", document_date=date,
        letterhead=w4.agency_letterhead(c), running_header=w4.running_header(c),
        footer_left="JLHC Form NA-200  Initial In-Home Needs Assessment (Rev. 03/2026)",
        margins=(50, 50, 54, 60), font_size=9)
    W = doc.width
    facts: list[dict] = []
    F = facts.append

    doc.title_block(
        "INITIAL IN-HOME NEEDS ASSESSMENT",
        subtitle="RN care manager assessment for private-duty home care services",
        meta=[("Assessment date", w4.d(date)), ("Visit type", "Initial, in home"),
              ("Client ID", ag["client_id"]), ("Assessor", author)])

    # ------------------------------------------------------------------ A. client
    w4.section(doc, "A. CLIENT AND VISIT INFORMATION")
    doc.label_values([
        ("Client", p["full_name"]), ("Date of birth", f"{p['dob_display']} ({p['age']})"),
        ("Primary language", p["language"]), ("Code status", p["code_status"]["value"]),
        ("Home health agency", ix["provider.home_health_thistlewood"]["name"]),
        ("Primary care", ix["provider.pcp_lindqvist"]["name"]),
    ], columns=2, label_width=86)
    doc.label_values([
        ("Address", p["address"]["single_line"]),
        ("Present at visit", "Maya R. Ellison (client); Leah M. Park (daughter)"),
    ], columns=1, label_width=86)
    F(dg.fact("patient.identity", "patient", f"Client {p['full_name']} Date of birth {p['dob_display']} ({p['age']})",
              full_name=p["full_name"], dob=p["dob"], age=p["age"]))

    w4.section(doc, "B. REASON FOR ASSESSMENT AND BACKGROUND")
    hh = ix["provider.home_health_thistlewood"]
    hosp = ix["provider.hospital_wrenfield"]
    doc.paragraph(
        f"Maya is a 78-year-old retired school librarian seen in her home on postoperative day 7 after an "
        f"uncomplicated right total knee arthroplasty on {w4.d('2026-11-10')} at {hosp['name']}. She was discharged "
        f"on {w4.d('2026-11-12')} with {hh['name']} providing skilled nursing and physical therapy under the Medicare "
        f"home health benefit. Before surgery she lived alone and was fully independent. Her daughter, Leah M. Park, "
        f"has stayed with her since discharge and returns home to North Carolina on {w4.d('2026-11-29')}. Maya and "
        f"Leah are requesting private-duty personal care now and a live-in caregiver from {w4.d('2026-11-30')}.")
    layout = ix["safety.home_layout"]
    doc.label_values([
        ("Home", f"{p['address']['home_type']}. {layout['summary_line']}"),
        ("Household", "Lives alone; daughter staying temporarily (through 11/29/2026). Pets: none."),
    ], columns=1, label_width=86)
    F(dg.fact("patient.living_situation", "patient", "Before surgery she lived alone and was fully independent.",
              lived_alone_before_surgery=True, daughter_departs="2026-11-29", home_type=p["address"]["home_type"]))
    F(dg.fact("safety.home_layout", "safety", layout["summary_line"]))

    doc.heading("Active diagnoses", 3)
    rows = []
    widths = [232, 110, W - 342]
    for cd in c["conditions"]:
        icd = cd["icd10"] if isinstance(cd["icd10"], str) else ", ".join(cd["icd10"])
        rows.append([cd["name"], icd, cd["status"]])
        w4.check_fit("dx", [cd["name"]], widths[0], 8)
        w4.check_fit("icd", [icd], widths[1], 8)
        F(dg.fact(cd["fact_id"], "condition", f"{cd['name']} {icd} {cd['status']}",
                  name=cd["name"], icd10=cd["icd10"], status=cd["status"]))
    doc.table(rows, header=["Diagnosis", "ICD-10", "Status"], col_widths=widths)

    allergy_lines = [a["summary_line"] for a in c["allergies"]]
    doc.note("<br/>".join(dg.esc(x) for x in allergy_lines)
             + "<br/>Epinephrine 0.3 mg auto-injector twin pack kept in the red pouch on the kitchen counter next to "
               "the refrigerator.", title="ALLERGIES", tone="warning", markup=True)
    for a in c["allergies"]:
        F(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"], severity=a["severity"],
                  reaction=a["reaction"]))

    # ------------------------------------------------------------------ C. cognition
    w4.section(doc, "C. COGNITION, COMMUNICATION AND SENSES")
    doc.checkboxes([("Alert", True), ("Oriented to person, place and time", True), ("Confused", False),
                    ("Forgetful", False), ("Anxious", False), ("Depressed mood", False)],
                   prompt="Mental status:")
    doc.checkboxes([("Makes own decisions", True), ("Needs support with decisions", False),
                    ("Surrogate decision-maker acting", False)], prompt="Decision-making:")
    doc.label_values([
        ("Cognition", w4.us(fs["cognition"]["summary_line"])),
        ("Communication", fs["communication"]["summary_line"]),
        ("Hearing", fs["hearing"]["summary_line"]),
        ("Vision", w4.us(fs["vision"]["summary_line"])),
        ("Preferences", ix["pref.communication"]["summary_line"]),
    ], columns=1, label_width=86)
    F(dg.fact("func.cognition", "functional_status", w4.us(fs["cognition"]["summary_line"]),
              status="Cognitively intact", mini_cog="5 of 5", mini_cog_date="2026-11-13"))
    F(dg.fact("func.communication", "functional_status", fs["communication"]["summary_line"]))
    F(dg.fact("func.hearing", "functional_status", fs["hearing"]["summary_line"], hearing_aids=False))
    F(dg.fact("func.vision", "functional_status", w4.us(fs["vision"]["summary_line"]), glasses="progressive"))

    # ------------------------------------------------------------------ D. mobility / falls
    w4.section(doc, "D. MOBILITY, FALL HISTORY AND FALL RISK", 160)
    mob = fs["mobility"]
    falls = ix["history.falls"]
    wb = ix["pt.weight_bearing"]
    doc.checkboxes([("None", False), ("Cane", False), ("Front-wheeled rolling walker", True),
                    ("Wheelchair", False)], prompt="Assistive device:")
    falls_text = w4.us(falls["summary"])
    doc.label_values([
        ("Mobility", mob["summary_line"]),
        ("Weight bearing", wb["summary_line"]),
        ("Falls", falls_text),
    ], columns=1, label_width=86)
    F(dg.fact("func.mobility", "functional_status", mob["summary_line"], device=mob["device"],
              transfers=mob["transfers"], stairs=mob["stairs"], weight_bearing="as tolerated, right leg"))
    F(dg.fact("history.falls", "history", falls_text, falls_past_12_months=0, reported="2026-11-17"))

    morse = fs["morse"]
    scales = {
        "func.morse_history_of_falling": [("No", 0), ("Yes", 25)],
        "func.morse_secondary_diagnosis": [("No", 0), ("Yes", 15)],
        "func.morse_ambulatory_aid": [("None/bed rest/nurse assist", 0), ("Crutches/cane/walker", 15),
                                      ("Furniture", 30)],
        "func.morse_iv_access": [("No", 0), ("Yes", 20)],
        "func.morse_gait": [("Normal/bed rest/wheelchair", 0), ("Weak", 10), ("Impaired", 20)],
        "func.morse_mental_status": [("Oriented to own ability", 0), ("Overestimates/forgets limitations", 15)],
    }
    mrows = []
    for k, it in enumerate(morse["items"], start=1):
        opts = [(f"{lbl} ({pts})", lbl == it["level"]) for lbl, pts in scales[it["fact_id"]]]
        assert sum(1 for _, chk in opts if chk) == 1, it
        mrows.append([f"{k}. {it['item']}", cb_cell(opts), str(it["score"]), it["description"]])
    total = sum(it["score"] for it in morse["items"])
    assert total == morse["total"]
    mrows.append(["", "<b>TOTAL MORSE FALL SCALE SCORE</b>", f"<b>{total}</b>", f"<b>{morse['risk_level']}</b>"])
    doc.spacer(2)
    doc.heading("Morse Fall Scale", 3)
    doc.table(mrows, header=["Item", "Response (points)", "Score", "Finding"], col_widths=[150, 196, 36, W - 382],
              align=["left", "left", "center", "left"])
    doc.paragraph(f"{morse['summary_line']} Risk levels: {morse['risk_cutoffs']}.", style="body_tight")
    doc.paragraph("Item structure after Morse JM, Morse RM, Tylko SJ. Canadian Journal on Aging 1989;8(4):366-377 "
                  "(recreated in agency layout).", style="tiny")
    F(dg.fact("func.morse_total", "functional_status", morse["summary_line"], total=morse["total"],
              risk_level=morse["risk_level"]))
    fr = ix["safety.fall_risk"]
    doc.spacer(3)
    doc.paragraph(f"<b>Fall precautions.</b> {dg.esc(fr['summary_line'])}", markup=True)
    w4.bullets(doc, fr["measures"], style="small")
    F(dg.fact("safety.fall_risk", "safety", fr["summary_line"]))

    # ------------------------------------------------------------------ E. home safety
    w4.section(doc, "E. HOME SAFETY CHECK")
    hs = [("Entrances and steps", "safety.home_steps"), ("Bathroom", "safety.bathroom_equipment"),
          ("Rugs and cords", "safety.rugs_cords"), ("Lighting", "safety.lighting"),
          ("Smoke and CO alarms", "safety.smoke_co")]
    doc.table([[lbl, w4.us(ix[fid]["summary_line"])] for lbl, fid in hs], header=["Area", "Finding"],
              col_widths=[100, W - 100], bold_first_col=True)
    rec = ix["safety.home_recommendations"]
    doc.spacer(4)
    doc.paragraph(f"<b>Open recommendations:</b> {dg.esc(rec['summary_line'])}", markup=True)
    for lbl, fid in hs:
        F(dg.fact(fid, "safety", w4.us(ix[fid]["summary_line"])))
    F(dg.fact("safety.home_recommendations", "safety", rec["summary_line"], status="Open as of 2026-11-17"))

    # ------------------------------------------------------------------ F. skin
    w4.section(doc, "F. SKIN")
    doc.checkboxes([("Surgical incision (right knee)", True), ("Pressure injury", False), ("Other wound", False),
                    ("Rash", False)], prompt="Skin integrity:")
    doc.paragraph("Right knee surgical incision with staples. Incision care and wound assessment are done by the "
                  "home health nurse; agency caregivers observe and report only. Status after staple removal: see "
                  "addendum dated 11/25/2026.")

    # ------------------------------------------------------------------ G. nutrition
    w4.section(doc, "G. NUTRITION, SWALLOWING AND ELIMINATION")
    diets = [ix["diet.consistent_carb"], ix["diet.sodium_2000"], ix["diet.peanut_free"], ix["diet.shellfish_free"]]
    doc.label_values([
        ("Diet", diets[0]["summary_line"]),
        ("Sodium", diets[1]["summary_line"]),
        ("Peanut allergy", diets[2]["summary_line"]),
        ("Shellfish allergy", diets[3]["summary_line"]),
        ("Swallowing", fs["swallowing"]["summary_line"]),
        ("Continence", fs["continence"]["summary_line"]),
    ], columns=1, label_width=86)
    F(dg.fact("diet.consistent_carb", "diet", diets[0]["summary_line"], meal_carb_g="45-60", snack_carb_g="15-20",
              snacks_per_day=2))
    F(dg.fact("diet.sodium_2000", "diet", diets[1]["summary_line"], limit_mg_per_day=2000))
    F(dg.fact("diet.peanut_free", "diet", diets[2]["summary_line"], restriction="peanut-free"))
    F(dg.fact("diet.shellfish_free", "diet", diets[3]["summary_line"], restriction="shellfish-free"))
    F(dg.fact("func.swallowing", "functional_status", fs["swallowing"]["summary_line"]))
    F(dg.fact("func.continence", "functional_status", fs["continence"]["summary_line"]))

    # ------------------------------------------------------------------ H. monitoring / therapy
    w4.section(doc, "H. HEALTH MONITORING, MEDICATIONS AND THERAPY")
    bg, bp = ix["monitor.blood_glucose"], ix["monitor.blood_pressure"]
    ptp = c["pt_plan"]
    doc.label_values([
        ("Blood glucose", f"{bg['summary_line']} {bg['performed_by']}."),
        ("Blood pressure", bp["summary_line"]),
        ("Medications", "Maya takes her own medicines from the weekly organizer filled by the home health nurse. "
                        "Caregiver role: reminders, observation and recording only."),
        ("Physical therapy", w4.us(ptp["summary_line"])),
    ], columns=1, label_width=86)
    F(dg.fact("monitor.blood_glucose", "monitoring", bg["summary_line"], times=bg["times"], target=bg["target"],
              frequency=bg["frequency"]))
    F(dg.fact("monitor.blood_pressure", "monitoring", bp["summary_line"], times=bp["times"],
              frequency=bp["frequency"]))
    F(dg.fact("pt.plan", "therapy", w4.us(ptp["summary_line"]), frequency=ptp["frequency"],
              visit_days=ptp["visit_days"], visit_time="10:30", last_visit=ptp["last_visit"]))

    # ------------------------------------------------------------------ I. ADL / IADL
    w4.section(doc, "I. ADL / IADL NEEDS SUMMARY", 160)
    katz, lawton = fs["katz"], fs["lawton"]
    doc.paragraph(f"<b>{dg.esc(katz['summary_line'])}</b> {dg.esc(lawton['summary_line'])} Item scoring on the "
                  "separate Katz/Lawton form dated 11/17/2026.", markup=True)
    F(dg.fact("func.katz_total", "functional_status", katz["summary_line"], total=katz["total"], max=katz["max"]))
    F(dg.fact("func.lawton_total", "functional_status", lawton["summary_line"], total=lawton["total"],
              max=lawton["max"], baseline="8 of 8"))
    kz = {it["item"]: it for it in katz["items"]}
    lw = {it["item"]: it for it in lawton["items"]}
    need_rows = [
        ["Bathing", "Hands-on help", kz["Bathing"]["description"]],
        ["Dressing", "Hands-on help (lower body)", kz["Dressing"]["description"]],
        ["Toileting", "Independent", kz["Toileting"]["description"]],
        ["Transferring", "Independent", kz["Transferring"]["description"]],
        ["Continence", "Independent", kz["Continence"]["description"]],
        ["Feeding", "Independent", kz["Feeding"]["description"]],
        ["Meal preparation", "Total help", f"{lw['Food preparation']['level']}; {lw['Food preparation']['description'].lower()}"],
        ["Housekeeping", "Needs help", lw["Housekeeping"]["description"]],
        ["Laundry", "Total help", f"{lw['Laundry']['level']}; {lw['Laundry']['description'].lower()}"],
        ["Shopping", "Total help", lw["Shopping"]["description"]],
        ["Transportation", "Escort needed", f"{lw['Mode of transportation']['description']}; "
                                            "escort and transportation to appointments"],
        ["Medications", "Set-up by nurse", lw["Responsibility for own medications"]["description"]],
        ["Telephone / finances", "Independent", f"{lw['Ability to use telephone']['description']}; "
                                                f"{lw['Ability to handle finances']['description'].lower()}"],
    ]
    doc.table(need_rows, header=["Activity", "Assistance level", "Observation / caregiver task"],
              col_widths=[96, 112, W - 208], bold_first_col=True)

    # ------------------------------------------------------------------ J. routine and preferences
    w4.section(doc, "J. DAILY ROUTINE AND PERSONAL PREFERENCES")
    rts = [ix["routine.wake"], ix["routine.afternoon_rest"], ix["routine.bedtime"]]
    prefs = [ix["pref.bathing"], ix["pref.clothing"]]
    doc.table([["07:00", rts[0]["summary_line"] + " " + rts[0]["details"]],
               ["14:30-16:00", rts[1]["summary_line"]],
               ["21:30", rts[2]["summary_line"]],
               ["Bathing", prefs[0]["summary_line"]],
               ["Clothing", prefs[1]["summary_line"]]],
              header=["Time / topic", "Routine or preference"], col_widths=[78, W - 78], bold_first_col=True)
    F(dg.fact("routine.wake", "routine", rts[0]["summary_line"], time="07:00"))
    F(dg.fact("routine.afternoon_rest", "routine", rts[1]["summary_line"], start="14:30", end="16:00"))
    F(dg.fact("routine.bedtime", "routine", rts[2]["summary_line"], time="21:30"))
    F(dg.fact("pref.bathing", "preference", prefs[0]["summary_line"], days=["Tuesday", "Friday"],
              time_of_day="morning"))
    F(dg.fact("pref.clothing", "preference", prefs[1]["summary_line"]))

    # ------------------------------------------------------------------ K. caregiver support
    w4.section(doc, "K. FAMILY AND CAREGIVER SUPPORT")
    leah, ruth = ix["contact.leah_park"], ix["contact.ruth_okafor"]
    hcp = c["advance_directives"]["health_care_proxy"]
    w4.check_fit("support.rel", [leah["relationship"], ruth["relationship"]], 186, 8)
    doc.table([
        [leah["name"], leah["relationship"], leah["phone_mobile"],
         f"Lives in Durham, NC; staying with Maya until {w4.d('2026-11-29')}; weekly video call Wednesday 19:00"],
        [ruth["name"], ruth["relationship"], ruth["phone_mobile"],
         f"{ruth['availability']}; {ruth['notes'].lower()[0]}{ruth['notes'][1:]}"],
    ], header=["Name", "Relationship", "Phone", "Support available"], col_widths=[70, 186, 62, W - 318])
    doc.paragraph(f"<b>Health care proxy.</b> {dg.esc(hcp['summary_line'])} Copy placed in the client binder "
                  f"{w4.d('2026-11-17')}.", markup=True)
    doc.paragraph(f"<b>Caregiver support.</b> Leah lives out of state and leaves on {w4.d('2026-11-29')}. Interim "
                  f"hourly aide visits will help with bathing, dressing, exercise reminders and light housekeeping "
                  f"while Leah works remotely from Maya's home. After {w4.d('2026-11-29')} Maya needs a caregiver in "
                  "the home day and night during recovery.", markup=True)
    F(dg.fact("contact.leah_park", "contact", f"{leah['name']} {leah['relationship']} {leah['phone_mobile']}",
              name=leah["name"], relationship=leah["relationship"], phone_mobile=leah["phone_mobile"]))
    F(dg.fact("contact.ruth_okafor", "contact", f"{ruth['name']} {ruth['relationship']} {ruth['phone_mobile']}",
              name=ruth["name"], relationship=ruth["relationship"], phone_mobile=ruth["phone_mobile"]))
    F(dg.fact("advance.health_care_proxy", "advance_directive", hcp["summary_line"], agent=hcp["agent"],
              alternate_agent=hcp["alternate_agent"], agent_phone=leah["phone_mobile"]))

    # ------------------------------------------------------------------ L. recommendations
    w4.section(doc, "L. RECOMMENDED SERVICES, HOURS AND PLAN", 180)
    dh, br, sl = cg["duty_hours"], cg["breaks"], cg["sleep"]
    doc.paragraph(f"<b>Services recommended:</b> {dg.esc(terms['services'])}.", markup=True)
    doc.table([
        ["Interim hourly visits", interim["schedule"],
         f"{w4.d(interim['start'])} to {w4.d(interim['end'])} (no visit Thursday 11/26/2026, Thanksgiving); "
         "4 hours per visit"],
        ["Live-in caregiver", "Monday 07:00 to Saturday 07:00",
         f"Starting {w4.d(terms['live_in_start'])}; on duty {dh['start']}-{dh['end']} with a 2-hour break "
         f"{br['daily_break_start']}-{br['daily_break_end']} while Maya rests; sleep period "
         f"{sl['start']}-{sl['end']}; bedside chime for night help"],
        ["Weekend relief (live-in)", "Saturday 07:00 to Monday 07:00", "Same daily schedule as the live-in caregiver"],
    ], header=["Service", "Days / hours", "Details"], col_widths=[112, 150, W - 262], bold_first_col=True)
    goals = [ix["goal.dressing"], ix["goal.bathing"]]
    doc.heading("Care goals (ADL)", 3)
    w4.bullets(doc, [f"{g['goal']} by {w4.d(g['target_date'])} (baseline: {w4.us(g['baseline']).lower()[0]}"
                 f"{w4.us(g['baseline'])[1:]})." for g in goals], style="small")
    doc.heading("Caregiver training before live-in start", 3)
    doc.paragraph("Client-specific training with the RN care manager: epinephrine auto-injector use, low blood sugar "
                  "15-15 rule, knee replacement precautions, guarding with a walker and on steps.", style="small")
    doc.heading("Supervision", 3)
    doc.paragraph(terms["supervision"] + ".", style="small")
    F(dg.fact("goal.dressing", "care_goal", f"{goals[0]['goal']} by {w4.d(goals[0]['target_date'])}",
              target_date=goals[0]["target_date"]))
    F(dg.fact("goal.bathing", "care_goal", f"{goals[1]['goal']} by {w4.d(goals[1]['target_date'])}",
              target_date=goals[1]["target_date"]))

    with doc.keep_together():
        doc.heading("SIGNATURES", 2)
        doc.paragraph("Assessment findings and the recommended plan were reviewed with the client, who agrees with "
                      "the plan and signed the service agreement today.", style="small")
        doc.signature([{"label": "RN Care Manager", "signature": "Monique Bellamy RN",
                        "name": f"{author}, Care Manager", "date": w4.d(date)},
                       {"label": "Client", "signature": "Maya R. Ellison", "name": p["full_name"],
                        "date": w4.d(date)}], columns=2)

    # ------------------------------------------------------------------ addendum
    with doc.keep_together():
        doc.heading("ADDENDUM - 11/25/2026 (CARE MANAGER UPDATE BEFORE LIVE-IN START)", 1)
        skin = fs["skin"]
        doc.label_values([
            ("Skin", w4.us(skin["summary_line"])),
            ("Ambulation", f"Per home PT: {ptp['current_status']['ambulation']} (11/25/2026)."),
            ("Caregiver", f"Live-in caregiver {cg['name']}, HHA, assigned {w4.d(cg['assigned_date'])}; start "
                          f"Monday {w4.d(cg['start_date'])} at {cg['start_time']}."),
            ("Training", w4.us(cg["client_specific_training"]) + "."),
        ], columns=1, label_width=86)
        doc.signature([{"label": "RN Care Manager", "signature": "Monique Bellamy RN",
                        "name": f"{author}, Care Manager", "date": w4.d("2026-11-25")}], columns=2)
    F(dg.fact("func.skin", "functional_status", w4.us(skin["summary_line"]), incision="right knee, about 6 inches",
              staples_removed="2026-11-23", drainage="none"))

    n = doc.build()
    print(f"built {path.name}: {n} pages")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=plan["category"], document_date=date,
                author=f"{author}, {ag['name']}", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
