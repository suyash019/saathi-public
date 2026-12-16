"""daily_care_log_template: blank Juniper Lane Home Care (Synthetic) daily care log, client prefilled.

SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use.

A three-page live-in caregiver log that is printed for this client and completed once a day:
page 1 client header, allergies, health checks and the medication reminder record; page 2
meals/fluids, exercise, walks, personal care, household, bowel, night calls and sign-off;
page 3 the client-specific instructions and "when to call" reference printed on the back.
Every prefilled value (times, medicines, doses, targets, thresholds, phone numbers) comes from
tools/docgen/canonical/maya.json; the write-in fields are blank.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
import _w6_common as w  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.pdfbase.pdfmetrics import stringWidth  # noqa: E402
from reportlab.platypus import Paragraph, Table, TableStyle  # noqa: E402

DOC_ID = "daily_care_log_template"
RED = "#9B1C1C"


def strip_dot(s: str) -> str:
    return s[:-1] if s.endswith(".") else s


def main() -> int:
    c = w.canon()
    pl = w.plan(c, DOC_ID)
    p, a, cg = c["patient"], c["agency"], c["caregiver"]
    cm = w.by_id(c, "provider.care_manager_bellamy")
    leah = w.by_id(c, "contact.leah_park")
    hh = w.by_id(c, "provider.home_health_thistlewood")
    ortho = w.by_id(c, "provider.ortho_feldhaus")
    pcp = w.by_id(c, "provider.pcp_lindqvist")
    relief = cg["weekend_relief"]
    code = p["code_status"]
    molst = c["advance_directives"]["molst"]
    allergies = [w.by_id(c, f"allergy.{k}") for k in ("peanut", "shellfish", "penicillin")]
    epi = w.by_id(c, "med.epinephrine")
    mon = {k: w.by_id(c, f"monitor.{k}") for k in
           ("blood_glucose", "blood_pressure", "pain", "bowel", "incision", "dvt_signs", "weight")}
    meds = {m["fact_id"]: m for m in c["medications"]}
    ptp = c["pt_plan"]
    hep, icing, walker = ptp["hep_schedule"], ptp["icing"], ptp["walker_ambulation"]
    fluids = w.by_id(c, "diet.fluids")
    carb = w.by_id(c, "diet.consistent_carb")
    care = {k: w.by_id(c, f"care.{k}") for k in
            ("breakfast_prep", "lunch_prep", "supper_prep", "snacks", "hydration", "exercise_assistance",
             "mobility_walks", "documentation", "medication_reminders", "icing_elevation", "bathing", "dressing",
             "morning_assist", "evening_routine", "night_availability")}
    date = pl["document_date"]
    path = dg.packet_path(pl["filename"])
    cg_line = (f"{cg['name']}, HHA - live-in caregiver, Mon {cg['duty_hours']['start']} to Sat "
               f"{cg['days_off']['summary'].split('from Saturday ')[1].split(' ')[0]} - mobile {cg['phone']}")
    assert "Saturday 07:00" in cg["days_off"]["summary"]

    doc = dg.DocBuilder(
        path, title=pl["title"], author=f"{cm['name']}, {a['name']}",
        subject="Daily care log template prefilled for one client (synthetic)", document_date=date,
        letterhead=w.jlhc_letterhead(c, style="band", department="Client care records", tagline=None),
        running_header=f"DAILY CARE LOG  |  {p['full_name']}  |  DOB {p['dob_display']}  |  Date ____/____/20____",
        footer_left="JLHC Form DCL-04 (Rev. 06/2026)   One log per day - file in the client binder",
        margins=(36, 36, 36, 50), font_size=8.6, accent=w.JLHC_GREEN)
    W = doc.width

    def tbl(rows, widths, header=None, fs=7.5, extra=None, valign="BOTTOM", zebra=False, row_heights=None):
        return w.section_table(doc, rows, widths, header=header, font_size=fs, extra=extra, valign=valign,
                               zebra=zebra, row_heights=row_heights)

    def instr(text, size=7.4):
        doc.paragraph(text, style="small", fontSize=size, leading=size * 1.25, spaceAfter=1.5,
                      textColor=colors.HexColor("#333333"))

    def blank(n=10):
        return "_" * n

    # ------------------------------------------------------------------ page 1 header
    head = Table([[Paragraph("<b>DAILY CARE LOG</b>", doc.style("title", fontSize=15, leading=17)),
                   Paragraph("Date: ____ / ____ / 20____", doc.style("body", fontSize=9.5, alignment=2))]],
                 colWidths=[W * 0.55, W * 0.45])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "BOTTOM"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                              ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
    doc.add(head)
    doc.spacer(3)
    w.kv_grid(doc, [
        ("Client", p["full_name"], "Date of birth", p["dob_display"]),
        ("Client ID", a["client_id"], "Address", p["address"]["single_line"]),
        ("Code status", f"{code['value']} - attempt CPR; intubation and ventilation acceptable; transfer to "
                        f"hospital (MOLST {w.us(molst['date_signed'])} on refrigerator door)"),
        ("Caregiver", cg_line),
        ("Relief caregiver", f"{relief['name']}, {relief['credentials']} - weekends, Sat 07:00 to Mon 07:00 - "
                             f"mobile {relief['phone']}"),
        ("Care manager", f"{cm['name']} {cm['phone']}  |  Agency on-call (after hours) {a['after_hours_on_call']}"),
    ], widths=(0.14, 0.40, 0.12, 0.34), font_size=7.8)
    doc.spacer(4)

    # allergy band
    ast = doc.style("cell", fontSize=8.0, leading=9.8)
    al_rows = [[Paragraph("<b>ALLERGIES</b>", doc.style("cell", fontSize=8.6, textColor=colors.white)),
                Paragraph("<br/>".join(dg.esc(x["summary_line"]) for x in allergies), ast)],
               ["", Paragraph(dg.esc("Epinephrine auto-injector: red zippered pouch on the kitchen counter next to "
                                     "the refrigerator."), ast)]]
    at = Table(al_rows, colWidths=[W * 0.14, W * 0.86])
    at.setStyle(TableStyle([("BACKGROUND", (0, 0), (0, -1), dg.to_color(RED)), ("SPAN", (0, 0), (0, 1)),
                            ("BOX", (0, 0), (-1, -1), 1.2, dg.to_color(RED)),
                            ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 4),
                            ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                            ("BACKGROUND", (1, 0), (1, -1), colors.HexColor("#FBEDED"))]))
    assert "red zippered pouch on the kitchen counter next to the refrigerator" in epi["special_instructions"]
    doc.add(at)

    # ------------------------------------------------------------------ A. health checks
    doc.heading("A. Health checks (record the result and initial)", 1)
    gl, bpm = mon["blood_glucose"], mon["blood_pressure"]
    tbl([
        [gl["times"][0], "Blood glucose before breakfast - Maya does her own fingerstick", "________ mg/dL", ""],
        [bpm["times"][0], "Blood pressure - seated, left arm, after 5 minutes rest, before morning medicines",
         "______ / ______ mmHg   pulse ______", ""],
        [mon["weight"]["times"][0], "Weight (Mondays only) - before breakfast, light clothing", "________ lb", ""],
        [gl["times"][1], "Blood glucose before supper", "________ mg/dL", ""],
        [mon["incision"]["times"][0], "Right knee incision (also after showers); temperature if warm or chills",
         "[ ] No change  [ ] Change  Temp ______", ""],
        [mon["dvt_signs"]["times"][0], "Both calves: new swelling, redness, warmth or pain", "[ ] None  [ ] Present", ""],
        ["Bedtime", "Pain score at bedtime (0-10)", "________ / 10", ""],
        ["Any time", "Extra glucose check for low blood sugar symptoms", "Time ______  ________ mg/dL", ""],
    ], [0.08, 0.52, 0.30, 0.10], header=["Time", "Check", "Result", "Initials"])

    # ------------------------------------------------------------------ B. medication reminders
    doc.heading("B. Medication reminder record", 1)
    asa_end = meds["med.aspirin"]["end_date"]
    instr("Maya takes her own medicines from the weekly organizer filled by the home health nurse: remind, watch "
          "and initial (do not fill the organizer or change doses). Report any missed or refused dose to the care "
          f"manager the same day. Aspirin stops after the evening dose on {w.us(asa_end)}.")

    def med_text(fid, anchor=None):
        m = meds[fid]
        name = m["name"].replace(" (cholecalciferol)", "")
        txt = f"{name}: {m['dose']} {m['route']}"
        if anchor:
            txt += f" {anchor}"
        return txt

    tick = lambda: w.boxes([("Taken", False)], size=7.2)  # noqa: E731
    miss = lambda: w.boxes([("Refused", False), ("Missed", False)], size=7.2, gap=5)  # noqa: E731
    asa_end = meds["med.aspirin"]["end_date"]
    med_rows = [
        ("07:30", "med.glipizide", ", " + meds["med.glipizide"]["meal_anchor"]),
        ("08:00", "med.metformin", "with breakfast"),
        ("08:00", "med.aspirin", "with breakfast"),
        ("08:00", "med.acetaminophen", None),
        ("08:00", "med.lisinopril", "in the morning"),
        ("08:00", "med.vitamin_d3", "with breakfast"),
        ("14:00", "med.acetaminophen", None),
        ("18:00", "med.metformin", "with supper"),
        ("18:00", "med.aspirin", "with supper"),
        ("20:00", "med.acetaminophen", None),
        ("20:00", "med.simvastatin", "in the evening"),
        ("20:00", "med.senna_docusate", "at bedtime"),
    ]
    rows, med_quote = [], {}
    med_w = W * 0.57 - 6
    for t, fid, anchor in med_rows:
        assert t in meds[fid]["times"], (fid, t)
        txt = med_text(fid, anchor).replace(" ,", ",")
        assert stringWidth(txt, doc.base_font, 7.3) < med_w, txt     # one line per medicine row
        rows.append([t, txt, tick(), miss(), ""])
        med_quote.setdefault(fid, (t, txt))
    tbl(rows, [0.07, 0.57, 0.10, 0.18, 0.08], header=["Time", "Medicine and dose", "Taken", "Not taken", "Initials"],
        fs=7.3, zebra=True)
    oxy = meds["med.oxycodone"]
    doc.spacer(3)
    doc.paragraph(f"<b>AS NEEDED:</b> {dg.esc(oxy['name'])}: {dg.esc(oxy['dose'])} {dg.esc(oxy['route'])} "
                  f"{dg.esc(oxy['frequency'])} not relieved by acetaminophen - at least {oxy['prn_min_interval_hours']} "
                  f"hours apart, no more than {oxy['prn_max_doses_per_day']} tablets in 24 hours (locked box).",
                  style="small", fontSize=7.6, spaceAfter=2)
    tbl([["", "", "", "", ""], ["", "", "", "", ""]], [0.16, 0.22, 0.22, 0.24, 0.16],
        header=["Time taken", "Pain before (0-10)", "Hours since last dose", "Pain 1 hour after (0-10)", "Initials"],
        fs=7.2, row_heights=[None, 12, 12])

    # ------------------------------------------------------------------ page 2
    doc.page_break()
    doc.heading("C. Meals, snacks and fluids", 1)
    sn = care["snacks"]
    snack_txt = strip_dot(sn["summary_line"])
    instr(f"{carb['summary_line']} {snack_txt}. Do not skip meals, especially breakfast after the glipizide dose. "
          f"Peanut-free and shellfish-free.")
    amt = lambda: w.boxes(["All", "3/4", "1/2", "<1/2"], size=6.8, gap=4)  # noqa: E731
    meal_rows = []
    for k in ("breakfast_prep", "lunch_prep", "supper_prep"):
        meal_rows.append([strip_dot(care[k]["summary_line"]), "", amt(), ""])
    meal_rows.insert(2, [f"Afternoon snack - {sn['times'][0]}", "", amt(), ""])
    meal_rows.append([f"Evening snack - {sn['times'][1]}", "", amt(), ""])
    tbl(meal_rows, [0.44, 0.27, 0.19, 0.10], header=["Meal or snack", "What she ate", "Amount eaten", "Water (cups)"],
        fs=7.3, row_heights=[None, 16, 16, 16, None, 16])   # supper row wraps: auto height
    cups = w.boxes([str(i) for i in range(1, 9)], size=7.4, gap=6)
    ft = Table([[Paragraph(f"<b>Fluids:</b> {dg.esc(care['hydration']['summary_line'])}",
                           doc.style("cell", fontSize=7.4, leading=9)), ""],
                [Paragraph(f"Goal - {dg.esc(fluids['summary_line'])}", doc.style("cell", fontSize=7.4, leading=9)), ""],
                [Paragraph("Cups today (tick each cup):", doc.style("cell", fontSize=7.4, leading=9)), cups]],
               colWidths=[W * 0.42, W * 0.58])
    ft.setStyle(TableStyle([("SPAN", (0, 0), (1, 0)), ("SPAN", (0, 1), (1, 1)),
                            ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#7A7A7A")),
                            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 4),
                            ("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F4F7F5"))]))
    doc.add(ft)

    doc.heading("D. Exercise, icing and walks", 1)
    instr(f"Caregiver: {care['exercise_assistance']['summary_line']}")
    yn = lambda: w.boxes(["Done"], size=7.2)  # noqa: E731
    ice = lambda: w.boxes(["Iced"], size=7.2)  # noqa: E731
    am = hep["morning"].split()[0]
    pm = hep["afternoon"].split()[0]
    pt_time = c["appointments"][[x["fact_id"] for x in c["appointments"]].index("appt.pt_home_visits")]["time"]
    tbl([
        [f"Morning exercises {am} (Tue, Thu, Sat, Sun)", yn(), "", "", ice(), ""],
        [f"PT visit {pt_time} (Mon, Wed, Fri) - ice after the visit", yn(), "", "", ice(), ""],
        [f"Afternoon exercises {pm} (daily)", yn(), "", "", ice(), ""],
    ], [0.40, 0.10, 0.14, 0.14, 0.10, 0.12],
        header=["Session", "Done", "Pain before", "Pain after", "Ice 20 min", "Initials"], fs=7.3,
        row_heights=[None, 14, 14, 14])
    mw = care["mobility_walks"]
    instr(f"Walks: {mw['summary_line']}")
    st = lambda: w.boxes(["Standby"], size=7.2)  # noqa: E731
    walk_rows = [[f"Walk {i + 1} - {t}", "", st(), ""] for i, t in enumerate(mw["times"])]
    tbl(walk_rows, [0.40, 0.30, 0.18, 0.12], header=["Walk with rolling walker", "Minutes / distance",
                                                    "Supervision", "Initials"], fs=7.3, row_heights=[None, 13, 13, 13])

    doc.heading("E. Personal care, household and elimination", 1)
    pc = [
        [w.boxes([(f"{care['morning_assist']['times'][0]} Up with standby help; walker in reach; pendant on", False)],
                 size=7.2),
         w.boxes([(f"{care['dressing']['times'][0]} Wash up at sink, lower-body dressing (reacher, sock aid)", False)],
                 size=7.2)],
        [w.boxes([("Shower (Tue/Fri) on shower chair", False), ("Sponge bath", False)], size=7.2, gap=6),
         w.boxes([(f"{care['evening_routine']['times'][0]} Evening routine; bedside set up; walker and chime in reach",
                   False)], size=7.2)],
        [w.boxes(["Dishes/counters", "Bed made", "Laundry (Mon/Thu)", "Trash (Wed)"], size=7.2, gap=6),
         w.boxes(["Bathroom (Wed)", "Vacuum/dust (Fri)", "Plants (Mon/Thu)", "Mail"], size=7.2, gap=6)],
    ]
    tbl(pc, [0.5, 0.5], fs=7.3, valign="MIDDLE")
    doc.spacer(2)
    tbl([[w.boxes(["Yes"], size=7.4, prompt="Bowel movement today:"), "Time ______",
          w.boxes(["No"], size=7.4), "Date of last BM ______________  (none in 3 days: call the nurse)"]],
        [0.28, 0.14, 0.08, 0.50], fs=7.4, valign="MIDDLE")
    doc.spacer(2)
    tbl([[w.boxes(["Calm", "Cheerful", "Worried", "Low", "New confusion"], size=7.2, gap=6, prompt="Mood:"),
          "Activities / companionship: ______________________"]], [0.58, 0.42], fs=7.3, valign="MIDDLE")

    doc.heading(f"F. Night ({cg['sleep']['start']}-{cg['sleep']['end']} sleep period) - log every call", 1)
    tbl([["", "", "", ""], ["", "", "", ""]], [0.14, 0.38, 0.32, 0.16],
        header=["Time", "Reason (chime, bathroom, pain, other)", "Help given", "Minutes awake"], fs=7.3,
        row_heights=[None, 14, 14])

    doc.heading("G. Notes, changes and concerns", 1)
    tbl([[""], [""]], [1.0], fs=7.3, row_heights=[14, 14], extra=[("GRID", (0, 0), (-1, -1), 0.3,
                                                                              colors.HexColor("#B0B0B0"))])
    doc.spacer(3)
    doc.paragraph(f"<b>{dg.esc(care['documentation']['summary_line'])}</b>  Called care manager today?  "
                  "[ ] No  [ ] Yes - time ______", style="small", fontSize=7.6)
    doc.spacer(8)
    doc.signature([{"label": "Caregiver signature", "date_label": "Time completed"},
                   {"label": "Reviewed by (care manager)", "date_label": "Date"}])

    # ------------------------------------------------------------------ page 3 reference
    doc.page_break()
    doc.heading("Client-specific instructions and when to call (reference - keep with the log)", 1)
    instr("Printed from the client's care plan. Check the binder for the newest version; the care manager "
          "updates this page when orders change.")

    def ref(title, summary, actions):
        doc.paragraph(f"<b>{dg.esc(title)}:</b> {dg.esc(summary)}", style="small", fontSize=7.8, leading=9.6,
                      spaceAfter=0.5)
        if actions:
            txt = " ".join(f"{dg.esc(strip_dot(cond))}: {dg.esc(act)}" for cond, act in actions)
            doc.paragraph(f"<i>When to act -</i> {txt}", style="small", fontSize=7.2, leading=8.9, leftIndent=10,
                          spaceAfter=3.5, textColor=colors.HexColor("#333333"))
        else:
            doc.spacer(3)

    def thr(m):
        return [(t["condition"], t["action"]) for t in m["report_thresholds"]]

    ref("Blood glucose", gl["summary_line"], thr(gl))
    ref("Blood pressure", bpm["summary_line"], thr(bpm))
    ref("Pain", mon["pain"]["summary_line"], thr(mon["pain"]))
    ref("Incision", mon["incision"]["summary_line"], thr(mon["incision"]))
    ref("Blood clot signs", mon["dvt_signs"]["summary_line"], thr(mon["dvt_signs"]))
    ref("Bowels", mon["bowel"]["summary_line"], thr(mon["bowel"]))
    ref("Weight", mon["weight"]["summary_line"], thr(mon["weight"]))
    ref("Home exercises", hep["summary_line"], [])
    ref("Icing", icing["summary_line"], [])
    ref("Walking", walker["summary_line"], [])
    ref("Diet", f"{carb['summary_line']} {fluids['summary_line']}", [])
    ref("Allergic reaction",
        "Peanuts (severe) and shellfish: strict avoidance. " + w.by_id(c, "safety.anaphylaxis")["summary_line"], [])
    doc.spacer(2)
    doc.heading("Who to call", 3)
    tbl([
        ["Emergency", "911 first - then the agency on-call line and Leah"],
        ["Care manager (non-emergency, first call)", f"{cm['name']} {cm['phone']}"],
        ["Agency office / on-call (24 hours)", f"{a['phone']} / {a['after_hours_on_call']}"],
        ["Home health nurse line (24 hours)", f"{hh['name']} {hh['after_hours']}"],
        ["Surgeon's office", f"{ortho['name']} {ortho['phone']} (after hours {ortho['after_hours']})"],
        ["Primary care", f"{pcp['name']} {pcp['phone']} (after hours {pcp['after_hours']})"],
        ["Daughter / health care proxy agent", f"{leah['name']} {leah['phone_mobile']}"],
    ], [0.38, 0.62], fs=7.6, zebra=True, valign="TOP")
    doc.build()

    # ------------------------------------------------------------------ facts
    F = dg.fact
    facts = [
        F("patient.identity", "patient", f"{p['full_name']} Date of birth {p['dob_display']}",
          full_name=p["full_name"], dob=p["dob"], client_id=a["client_id"]),
        F("patient.code_status", "code_status", f"{code['value']} - attempt CPR; intubation and ventilation acceptable",
          value=code["value"], detail=code["detail"]),
        F("caregiver.profile", "caregiver", cg_line, name=cg["name"], credentials="HHA", role=cg["role"],
          phone=cg["phone"], schedule="Monday 07:00 to Saturday 07:00"),
    ]
    for al in allergies:
        facts.append(F(al["fact_id"], "allergy", al["summary_line"], allergen=al["allergen"],
                       reaction=al["reaction"], severity=al["severity"]))
    for k, m in mon.items():
        facts.append(F(m["fact_id"], "monitoring", m["summary_line"], type=m["type"],
                       times=m.get("times"), frequency=m.get("frequency"), target=m.get("target")))
    for fid in ("med.glipizide", "med.metformin", "med.aspirin", "med.acetaminophen", "med.lisinopril",
                "med.vitamin_d3", "med.simvastatin", "med.senna_docusate"):
        t, txt = med_quote[fid]
        m = meds[fid]
        facts.append(F(fid, "medication", f"{t} {txt}", name=m["name"], dose=m["dose"], route=m["route"],
                       times=m["times"], frequency=m["frequency"],
                       **({"end_date": m["end_date"]} if m.get("end_date") else {})))
    facts.append(F("med.oxycodone", "medication",
                   f"{oxy['name']}: {oxy['dose']} {oxy['route']} {oxy['frequency']}",
                   name=oxy["name"], dose=oxy["dose"], route=oxy["route"], frequency=oxy["frequency"], prn=True,
                   prn_min_interval_hours=oxy["prn_min_interval_hours"],
                   prn_max_doses_per_day=oxy["prn_max_doses_per_day"]))
    facts += [
        F("pt.hep_schedule", "exercise_schedule", hep["summary_line"], sessions_per_day=hep["sessions_per_day"],
          morning=hep["morning"], afternoon=hep["afternoon"]),
        F("pt.icing", "physical_therapy", icing["summary_line"], duration_minutes=20, site="right knee"),
        F("pt.walker_ambulation", "physical_therapy", walker["summary_line"], times=walker["times"],
          duration="5-10 minutes", supervision="standby"),
        F("diet.fluids", "diet", f"Goal - {fluids['summary_line']}", target_cups="6-8", target_oz="48-64"),
        F("diet.consistent_carb", "diet", carb["summary_line"], meal_carb_g="45-60", snack_carb_g="15-20",
          snacks_per_day=carb["snacks_per_day"]),
        F("care.breakfast_prep", "care_task", strip_dot(care["breakfast_prep"]["summary_line"]),
          times=care["breakfast_prep"]["times"], carbohydrate_g="45-60"),
        F("care.lunch_prep", "care_task", strip_dot(care["lunch_prep"]["summary_line"]),
          times=care["lunch_prep"]["times"], carbohydrate_g="45-60"),
        F("care.supper_prep", "care_task", strip_dot(care["supper_prep"]["summary_line"]),
          times=care["supper_prep"]["times"], carbohydrate_g="45-60"),
        F("care.snacks", "care_task", f"{snack_txt}.", times=sn["times"], carbohydrate_g="15-20"),
        F("care.hydration", "care_task", care["hydration"]["summary_line"], target_cups="6-8"),
        F("care.exercise_assistance", "care_task", care["exercise_assistance"]["summary_line"],
          times=care["exercise_assistance"]["times"]),
        F("care.mobility_walks", "care_task", mw["summary_line"], times=mw["times"], duration="5-10 minutes"),
        F("care.documentation", "care_task", care["documentation"]["summary_line"],
          times=care["documentation"]["times"]),
    ]
    assert {f["fact_id"] for f in facts} == set(pl["facts"]), set(pl["facts"]) ^ {f["fact_id"] for f in facts}
    dg.finalize(DOC_ID, path=path, title=pl["title"], category=pl["category"], document_date=date,
                author=f"{cm['name']} ({a['name']})", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
