"""dietitian_plan: Registered dietitian medical nutrition therapy (MNT) consult note + patient plan.

SYNTHETIC demonstration record for a fictional patient. Every patient fact comes from the
canonical profile (tools/docgen/canonical/maya.json). Layout follows the usual outpatient
MNT note (assessment, nutrition prescription, intervention/education, monitoring and
evaluation) followed by the take-home eating plan given to the patient and caregivers.
No energy (kcal) estimate or PES nutrition-diagnosis statement is printed because the
canonical profile does not contain one (reported as a proposed canonical addition).
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.platypus import Paragraph, Table, TableStyle  # noqa: E402

DOC_ID = "dietitian_plan"
CATEGORY = "nutrition_plan"
BLUE = "#1F4E79"


def t12(hhmm: str) -> str:
    h, m = (int(x) for x in hhmm.split(":"))
    return f"{h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"


def times12(text: str) -> str:
    return re.sub(r"\b([01]\d|2[0-3]):([0-5]\d)\b", lambda m: t12(m.group(0)), text)


def us(iso: str) -> str:
    return dg.fmt_date(iso, "us")


def by_id(items, fid):
    return next(x for x in items if x["fact_id"] == fid)


def lc(s: str) -> str:
    return s[0].lower() + s[1:] if s else s


def plate_drawing(c, w, h):
    """Diabetes plate-method graphic (vector shapes only)."""
    cx, cy, r = w / 2, h / 2, min(w, h) / 2 - 4
    c.saveState()
    c.setFillColor(colors.HexColor("#EEEEEE"))
    c.setStrokeColor(colors.HexColor("#9A9A9A"))
    c.setLineWidth(1)
    c.circle(cx, cy, r + 3, stroke=1, fill=1)
    c.setStrokeColor(colors.white)
    c.setLineWidth(1.5)
    c.setFillColor(colors.HexColor("#7DB46C"))      # half: non-starchy vegetables
    c.wedge(cx - r, cy - r, cx + r, cy + r, 90, 180, stroke=1, fill=1)
    c.setFillColor(colors.HexColor("#E3A857"))      # quarter: carbohydrate foods
    c.wedge(cx - r, cy - r, cx + r, cy + r, 270, 90, stroke=1, fill=1)
    c.setFillColor(colors.HexColor("#C46A5A"))      # quarter: protein
    c.wedge(cx - r, cy - r, cx + r, cy + r, 0, 90, stroke=1, fill=1)
    # glass of water
    c.setFillColor(colors.HexColor("#CFE3F3"))
    c.setStrokeColor(colors.HexColor("#6A8FB0"))
    c.setLineWidth(0.8)
    c.rect(w - 14, h - 26, 10, 22, stroke=1, fill=1)
    c.restoreState()


def main() -> int:
    canon = dg.load_canonical()
    plan = next(d for d in canon["documents"] if d["doc_id"] == DOC_ID)
    patient = canon["patient"]
    providers = canon["providers"]
    rd = by_id(providers, "provider.dietitian_molloy")
    pcp = by_id(providers, "provider.pcp_lindqvist")
    conds = canon["conditions"]
    t2dm, htn = by_id(conds, "condition.t2dm"), by_id(conds, "condition.htn")
    tka = by_id(conds, "condition.tka_aftercare")
    anemia = by_id(conds, "condition.postop_anemia")
    vitd = by_id(conds, "condition.vitd_insufficiency")
    hist = canon["medical_history"]
    labs_post = by_id(hist, "history.labs_postop")
    preop = by_id(hist, "history.preop_visit")
    social = by_id(hist, "history.social")
    allergies = {a["fact_id"]: a for a in canon["allergies"]}
    diet = {d["fact_id"]: d for d in canon["dietary_restrictions"]}
    foods = canon["food_preferences"]
    meds = {m["fact_id"]: m for m in canon["medications"]}
    mon = {m["fact_id"]: m for m in canon["monitoring"]}
    safety = {s["fact_id"]: s for s in canon["safety_precautions"]}
    routines = {r["fact_id"]: r for r in canon["routines"]}
    appt = by_id(canon["appointments"], "appt.dietitian_followup")
    goal = by_id(canon["care_goals"], "goal.nutrition")
    hw = patient["height_weight"]

    doc_date = plan["document_date"]           # 2026-11-18 video visit
    path = dg.packet_path(plan["filename"])
    author = plan["author_person"]
    assert "2026-11-18" in rd["role"] and doc_date == "2026-11-18"

    rd_addr = rd["address"].split(", ")
    # Tel and Fax on separate lines so the right-hand contact block clears the long org name.
    lh = dg.Letterhead(
        org="Wrenfield Regional Medical Center (Synthetic)",
        department="Outpatient Nutrition Services - Medical Nutrition Therapy",
        address_lines=[", ".join(rd_addr[:2]), ", ".join(rd_addr[2:]), f"Tel {rd['phone']}", f"Fax {rd['fax']}"],
        website="www.example.org",
        logo="circle", color=BLUE, accent="#7FB3D5")
    running = (f"ELLISON, MAYA R.  |  MRN {patient['mrn']}  |  DOB {patient['dob_display']}  |  "
               f"MNT visit {us(doc_date)}")
    doc = dg.DocBuilder(path, title=plan["title"], author=f"{author}, {plan['author_org']}",
                        subject="Medical nutrition therapy consult and eating plan (synthetic)",
                        document_date=doc_date, letterhead=lh, running_header=running,
                        footer_left="NUT-MNT-02 Medical Nutrition Therapy Plan (Rev. 04/2026)", font_size=9.0)
    facts: list[dict] = []

    def F(fid, entity, quote, **fields):
        facts.append(dg.fact(fid, entity, " ".join(quote.split()), fields=fields))

    # ======================================================================================
    # Clinical note
    # ======================================================================================
    doc.title_block("MEDICAL NUTRITION THERAPY PLAN",
                    subtitle="Initial nutrition consultation - telehealth (video) visit",
                    meta=[("Visit date", us(doc_date)), ("Visit type", "Telehealth video"),
                          ("Dietitian", rd["name"]), ("Referred by", pcp["name"])])
    name_line = (f"Patient: {patient['full_name']}  |  DOB: {patient['dob_display']}  |  Age: {patient['age']}  |  "
                 f"Sex: {patient['sex']}  |  MRN: {patient['mrn']}")
    doc.paragraph(name_line, "bold", fontSize=9.4)
    F("patient.identity", "patient", name_line, full_name=patient["full_name"], dob=patient["dob"],
      age=patient["age"], sex=patient["sex"], mrn=patient["mrn"])
    ref_line = (f"Referring physician: {pcp['name']}, {pcp['organization']}, Tel {pcp['phone']}, "
                f"Fax {pcp['fax']}")
    doc.paragraph(ref_line)
    F("provider.pcp_lindqvist", "provider", ref_line, name=pcp["name"], organization=pcp["organization"],
      phone=pcp["phone"], fax=pcp["fax"], role="Referring physician (primary care)")
    doc.paragraph("Reason for referral: medical nutrition therapy for type 2 diabetes and hypertension "
                  "(diet orders: consistent carbohydrate; 2,000 mg sodium) during recovery from right total "
                  f"knee arthroplasty on {us('2026-11-10')}. Patient seen by secure video from her home.")

    # ----- (A) assessment --------------------------------------------------------------
    doc.heading("Nutrition Assessment", 1)
    doc.heading("Pertinent diagnoses", 3)
    t2_note = (f"Since {t2dm['onset']}; {lc(t2dm['status'])}; A1c {t2dm['last_a1c']['value']} "
               f"({us(t2dm['last_a1c']['date'])})")
    dx_rows = [
        [t2dm["name"], t2dm["icd10"], t2_note],
        [htn["name"], htn["icd10"], f"Since {htn['onset']}; {lc(htn['status'])}"],
        [tka["name"], ", ".join(tka["icd10"]), f"Surgery {us('2026-11-10')}; {lc(tka['status'])}"],
        [anemia["name"], anemia["icd10"], f"{anemia['status']}; Hgb {anemia['values']['postop_hemoglobin']}"],
        [vitd["name"], vitd["icd10"], vitd["management"]],
    ]
    doc.table(dx_rows, header=["Diagnosis", "ICD-10", "Notes"], col_widths=[0.44, 0.13, 0.43], font_size=8.3)
    F("condition.t2dm", "condition", f"{t2dm['name']} {t2dm['icd10']} {t2_note}",
      name=t2dm["name"], icd10=t2dm["icd10"], onset=t2dm["onset"], last_a1c=t2dm["last_a1c"])
    F("condition.htn", "condition", f"{htn['name']} {htn['icd10']} Since {htn['onset']}",
      name=htn["name"], icd10=htn["icd10"], onset=htn["onset"])

    doc.heading("Anthropometrics", 3)
    hw_line = (f"Height {hw['height']}; weight {hw['weight']} on {us(hw['weight_date'])}; BMI {hw['bmi']}.")
    doc.paragraph(hw_line + " Goal: maintain current weight while healing.")
    F("patient.height_weight", "patient", hw_line, height=hw["height"], weight=hw["weight"],
      weight_date=hw["weight_date"], bmi=hw["bmi"])

    doc.heading("Pertinent labs", 3)
    a1c = next(r for r in preop["results"] if r["test"] == "Hemoglobin A1c")
    labs = [[a1c["test"], a1c["value"], us(preop["date"])]]
    labs += [[r["test"], r["value"], us(labs_post["date"])] for r in labs_post["results"]]
    half = (len(labs) + 1) // 2           # two results per row, as lab panels print in compact notes
    lab_rows = [labs[i] + (labs[i + half] if i + half < len(labs) else ["", "", ""]) for i in range(half)]
    doc.table(lab_rows, header=["Test", "Result", "Date", "Test", "Result", "Date"],
              col_widths=[0.2, 0.17, 0.13, 0.2, 0.17, 0.13], font_size=8.3,
              extra_style=[("LINEAFTER", (2, 0), (2, -1), 1.0, colors.HexColor(BLUE))])
    doc.paragraph("Inpatient glucose 142-214 mg/dL on correction-scale insulin; metformin and glipizide resumed "
                  "at discharge.", "small")

    doc.heading("Medications with nutrition implications", 3)
    med_rows = []
    for fid, note in [("med.glipizide", "Low blood sugar risk; do not skip or delay breakfast"),
                      ("med.metformin", "Take with food"),
                      ("med.lisinopril", "No potassium salt substitutes"),
                      ("med.simvastatin", "Avoid grapefruit juice"),
                      ("med.oxycodone", "Constipation; no alcohol"),
                      ("med.senna_docusate", "Take with a full glass of water"),
                      ("med.vitamin_d3", "Take with a meal")]:
        m = meds[fid]
        med_rows.append([m["name"], f"{m['dose']}, {times12(m['frequency'])}", note])
    doc.table(med_rows, header=["Medication", "Dose and schedule", "Nutrition note"],
              col_widths=[0.34, 0.4, 0.26], font_size=8.0)

    doc.heading("Food allergies and intolerances", 3)
    pa, sh, pen = allergies["allergy.peanut"], allergies["allergy.shellfish"], allergies["allergy.penicillin"]
    doc.table([[pa["summary_line"], pa["verification"]],
               [sh["summary_line"], "Avoids all shellfish, including mollusks, on her allergist's advice"],
               [pen["summary_line"] + " (medication)", "Not food related"]],
              header=["Allergy - reaction - severity", "Comment"], col_widths=[0.5, 0.5], font_size=8.3)
    F("allergy.peanut", "allergy", pa["summary_line"], allergen=pa["allergen"], reaction=pa["reaction"],
      severity=pa["severity"])
    F("allergy.shellfish", "allergy", sh["summary_line"], allergen=sh["allergen"], reaction=sh["reaction"],
      severity=sh["severity"], scope=sh["scope"])
    F("allergy.penicillin", "allergy", pen["summary_line"], allergen=pen["allergen"], reaction=pen["reaction"],
      severity=pen["severity"])

    doc.heading("Diet and food history", 3)
    rb, rl, ra, rs, re_ = (routines[k] for k in ("routine.breakfast", "routine.lunch", "routine.afternoon_snack",
                                                  "routine.supper", "routine.evening_snack"))
    doc.paragraph(f"Usual pattern of 3 meals and 2 snacks: breakfast {t12(rb['time'])} at the kitchen table, lunch "
                  f"{t12(rl['time'])}, afternoon snack {t12(ra['time'])}, supper {t12(rs['time'])}, evening snack "
                  f"{t12(re_['time'])} (often with chamomile tea). Usual breakfast is oatmeal with blueberries and "
                  "cinnamon. Makes her own lentil and vegetable soup recipe without added salt; "
                  "currently needs meals prepared and served but likes to help seated at the kitchen table. "
                  f"Alcohol: {lc(social['alcohol'])}.")
    tex = diet["diet.texture"]
    doc.paragraph("Chewing and swallowing: " + tex["summary_line"])
    F("diet.texture", "diet", tex["summary_line"], texture="Regular", liquids="Thin")

    doc.heading("Estimated needs", 3)
    pr, fb, fl = diet["diet.protein"], diet["diet.fiber"], diet["diet.fluids"]
    cc, na = diet["diet.consistent_carb"], diet["diet.sodium_2000"]
    doc.table([
        ["Carbohydrate", f"{cc['meal_carb_g_min']}-{cc['meal_carb_g_max']} g per meal; "
                         f"{cc['snack_carb_g_min']}-{cc['snack_carb_g_max']} g per snack", "Consistent-carbohydrate diet order"],
        ["Protein", f"{pr['target_g_per_day']} g/day", f"Healing after surgery (weight {hw['weight_kg']} kg)"],
        ["Fiber", f"{fb['target_g_per_day']} g/day", "Constipation prevention while taking oxycodone"],
        ["Fluids", f"{fl['target_cups_min']}-{fl['target_cups_max']} cups ({fl['target_oz_min']}-{fl['target_oz_max']} oz)/day",
         "No fluid restriction"],
        ["Sodium", f"{na['limit_mg_per_day']:,} mg/day or less", "Hypertension diet order"],
    ], header=["Nutrient", "Target", "Basis"], col_widths=[0.18, 0.37, 0.45], font_size=8.3)

    # ----- prescription / intervention -----------------------------------------------------
    doc.heading("Nutrition Prescription", 1)
    rx = ("Consistent-carbohydrate diet (45-60 g carbohydrate per meal, 15-20 g per snack, 3 meals and 2 snacks), "
          "2,000 mg sodium, strictly peanut-free and shellfish-free, regular texture with thin liquids; protein "
          "75-90 g/day; fiber 21-25 g/day; fluids 48-64 oz/day; no grapefruit juice; no potassium salt "
          "substitutes; no alcohol while taking oxycodone.")
    doc.note(rx, title="Diet order as planned")

    doc.heading("Nutrition Interventions and Education", 1)
    doc.bullets([
        "Carbohydrate counting and the plate method; even carbohydrate distribution at consistent meal times; "
        "breakfast within 30 minutes of glipizide.",
        "Sodium label reading: under 600 mg per serving for a main dish and under 300 mg for a side dish.",
        "Peanut and shellfish avoidance, label reading (including undeclared mollusks) and kitchen cross-contact "
        "prevention for family and caregivers.",
        "Drug-nutrient interactions: grapefruit juice with simvastatin; potassium salt substitutes with lisinopril.",
        "Recognizing and treating low blood sugar (15-15 rule); juice saved for treating lows.",
        "Protein, fiber and fluid targets for healing and regular bowels; sample menu built from her favorite foods.",
    ], style="small")
    doc.paragraph("Written eating plan (attached) reviewed on screen and sent to the patient portal; "
                  "copy to the referring physician.", "small")

    doc.heading("Monitoring and Evaluation", 1)
    goal_line = f"Goal: {goal['goal']} (target date {us(goal['target_date'])})."
    doc.paragraph(goal_line)
    F("goal.nutrition", "care_goal", goal["goal"], goal=goal["goal"], target_date=goal["target_date"],
      review=goal["review"])
    bg = mon["monitor.blood_glucose"]
    bg_line = (f"Check blood glucose twice daily at {t12(bg['times'][0])} (before breakfast) and "
               f"{t12(bg['times'][1])} (before supper); target {bg['target'].replace(' before meals', '')}.")
    doc.bullets([
        "Monitor: fingerstick glucose log (twice daily) - " + bg["target"] + "; weekly Monday weight; meal intake "
        "and food notes; bowel pattern; any allergen exposure.",
        "Evaluate at follow-up: glucose pattern, weight trend, adherence to carbohydrate and sodium targets.",
    ], style="small")
    fu_line = f"Dietitian video visit Wednesday {us(appt['date'])} at {t12(appt['time'])}"
    doc.paragraph(f"<b>Follow-up:</b> {dg.esc(fu_line)} ({appt['duration_minutes']} minutes). "
                  f"{dg.esc(appt['prep'])}.")
    F("appt.dietitian_followup", "appointment", fu_line, date=appt["date"], day=appt["day"], time=appt["time"],
      duration_minutes=appt["duration_minutes"], type=appt["type"], prep=appt["prep"],
      location=appt["location"])
    with doc.keep_together():
        doc.signature([{"label": "Registered dietitian (electronically signed)", "signature": "Teresa Molloy",
                        "name": rd["name"], "date": us(doc_date)}], columns=2)
        sig_line = f"{rd['name']}  |  Tel {rd['phone']}  |  Fax {rd['fax']}  |  {rd['email']}"
        doc.paragraph(sig_line, "small")
        doc.paragraph(f"cc: {pcp['name']}, {pcp['organization']} (fax {pcp['fax']})", "small")
    F("provider.dietitian_molloy", "provider", sig_line, name=rd["name"], phone=rd["phone"], fax=rd["fax"],
      email=rd["email"], organization=rd["organization"])

    # ======================================================================================
    # Take-home eating plan
    # ======================================================================================
    doc.page_break()
    doc.heading("Your Eating Plan", 0)
    doc.paragraph(f"For {patient['full_name']} and her caregivers - from your nutrition visit on {us(doc_date)}. "
                  "Keep this page on the kitchen clipboard with the glucose log.", "subtitle")

    doc.heading("1. Carbohydrate: same amount, same times, every day", 1)
    doc.paragraph(cc["summary_line"], "bold")
    F("diet.consistent_carb", "diet", cc["summary_line"], meal_carb_g="45-60", snack_carb_g="15-20",
      meals_per_day=cc["meals_per_day"], snacks_per_day=cc["snacks_per_day"],
      meal_times=cc["meal_times"], snack_times=cc["snack_times"])
    doc.paragraph(cc["details"], "small")
    carb_rows = [
        ["Breakfast", t12(rb["time"]), "45-60 g", "Oatmeal with blueberries and cinnamon, toast, scrambled egg"],
        ["Lunch", t12(rl["time"]), "45-60 g", "Lentil and vegetable soup, whole-wheat roll, salad"],
        ["Afternoon snack", t12(ra["time"]), "15-20 g", "Small apple with sharp cheddar"],
        ["Supper", t12(rs["time"]), "45-60 g", "Roast chicken, brown rice, green beans, zucchini"],
        ["Evening snack", t12(re_["time"]), "15-20 g", "Plain Greek yogurt with berries; chamomile tea"],
    ]
    assert rb["time"] == cc["meal_times"]["breakfast"] and ra["time"] == cc["snack_times"]["afternoon"]
    doc.table(carb_rows, header=["Meal", "Time", "Carbohydrate", "Ideas from her favorite foods"],
              col_widths=[0.18, 0.12, 0.15, 0.55], font_size=8.4)
    for fid, meal, row in [("routine.breakfast", "breakfast", carb_rows[0]), ("routine.lunch", "lunch", carb_rows[1]),
                           ("routine.afternoon_snack", "afternoon snack", carb_rows[2]),
                           ("routine.supper", "supper", carb_rows[3]),
                           ("routine.evening_snack", "evening snack", carb_rows[4])]:
        F(fid, "routine", f"{row[0]} {row[1]} {row[2]}", meal=meal, time=routines[fid]["time"],
          carbohydrate_g=row[2].replace(" g", ""))

    plate_legend = [
        Paragraph("<b>Plate method (9-inch plate)</b>", doc.style("cell", fontSize=8.6)),
        Paragraph("Half: non-starchy vegetables such as green beans, zucchini, tomatoes or salad.",
                  doc.style("cell", fontSize=8.2)),
        Paragraph("Quarter: protein such as chicken, fish, eggs, tofu or Greek yogurt.", doc.style("cell", fontSize=8.2)),
        Paragraph("Quarter: whole grains, beans or starchy vegetables (brown rice, oatmeal, whole-wheat bread).",
                  doc.style("cell", fontSize=8.2)),
        Paragraph("Add a glass of water. Fruit counts as carbohydrate.", doc.style("cell", fontSize=8.2)),
    ]
    pt_ = Table([[dg.drawing_flowable(86, 70, plate_drawing), plate_legend]], colWidths=[96, doc.width - 96])
    pt_.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 2),
                             ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#B8C7D6"))]))
    doc.spacer(4)
    doc.add(pt_)

    doc.heading("2. Sodium (salt)", 1)
    doc.paragraph(na["summary_line"], "bold")
    F("diet.sodium_2000", "diet", na["summary_line"], limit_mg_per_day=na["limit_mg_per_day"])
    doc.paragraph(na["details"], "small")
    ks = diet["diet.no_potassium_salt_substitutes"]
    doc.paragraph(ks["summary_line"] + " " + ks["details"], "small")
    F("diet.no_potassium_salt_substitutes", "diet", ks["summary_line"], related_med="lisinopril")

    doc.heading("3. Food allergies: peanut and shellfish", 1)
    pf, sf, xc = diet["diet.peanut_free"], diet["diet.shellfish_free"], diet["diet.allergen_cross_contact"]
    doc.note(f"<b>{dg.esc(pf['summary_line'])}</b> {dg.esc(pf['details'])}", tone="warning")
    F("diet.peanut_free", "diet", pf["summary_line"], allergen="peanut")
    doc.note(f"<b>{dg.esc(sf['summary_line'])}</b> {dg.esc(sf['details'])}", tone="warning")
    F("diet.shellfish_free", "diet", sf["summary_line"], allergen="shellfish")
    doc.paragraph("<b>Cross-contact.</b> " + dg.esc(xc["summary_line"]) + " " + dg.esc(xc["details"]))
    F("diet.allergen_cross_contact", "diet", xc["summary_line"])
    ana = safety["safety.anaphylaxis"]
    doc.paragraph("<b>If a reaction happens:</b> " + dg.esc(ana["summary_line"]), "small")

    doc.heading("4. Medicines and food", 1)
    gz, mf, ls, sv = meds["med.glipizide"], meds["med.metformin"], meds["med.lisinopril"], meds["med.simvastatin"]
    gz_line = f"Glipizide {gz['dose']} at {t12(gz['times'][0])}, 30 minutes before breakfast"
    mf_line = f"Metformin {mf['strength']} with breakfast and with supper ({t12(mf['times'][0])} and {t12(mf['times'][1])})"
    ls_line = f"Lisinopril {ls['strength']} every morning"
    sv_line = f"Simvastatin {sv['strength']} every evening"
    gp = diet["diet.no_grapefruit_juice"]
    al = diet["diet.alcohol"]
    doc.bullets([
        f"<b>{dg.esc(gz_line)}:</b> {dg.esc(lc(gz['food_instructions']))}",
        f"<b>{dg.esc(mf_line)}:</b> {dg.esc(lc(mf['food_instructions']))}",
        f"<b>{dg.esc(ls_line)}:</b> {dg.esc(lc(ks['summary_line']))}",
        f"<b>{dg.esc(sv_line)}:</b> {dg.esc(gp['summary_line'])}",
        f"<b>Oxycodone (only as needed for severe pain):</b> {dg.esc(al['summary_line'])}",
    ])
    F("med.glipizide", "medication", gz_line, name="Glipizide", dose=gz["dose"], time=gz["times"][0],
      food_instructions=gz["food_instructions"])
    F("med.metformin", "medication", mf_line, name="Metformin", dose=mf["dose"], times=mf["times"],
      food_instructions=mf["food_instructions"])
    F("med.lisinopril", "medication", ls_line, name="Lisinopril", dose=ls["dose"], time=ls["times"][0],
      food_caution="No potassium salt substitutes")
    F("med.simvastatin", "medication", sv_line, name="Simvastatin", dose=sv["dose"], time=sv["times"][0],
      food_caution="Avoid grapefruit juice")
    F("diet.no_grapefruit_juice", "diet", gp["summary_line"], related_med="simvastatin")
    F("diet.alcohol", "diet", al["summary_line"])

    doc.heading("5. Low blood sugar (glipizide)", 1)
    hy = safety["safety.hypoglycemia"]
    doc.paragraph(hy["summary_line"], "bold")
    F("safety.hypoglycemia", "safety_precaution", hy["summary_line"], threshold_mg_dl=70,
      treatment="15-15 rule")
    doc.bullets([times12(x) for x in hy["measures"]], style="small")
    doc.paragraph(bg_line)
    F("monitor.blood_glucose", "monitoring", bg_line, times=bg["times"], frequency=bg["frequency"],
      target=bg["target"])
    thr = bg["report_thresholds"]
    doc.paragraph(f"Call the PCP office the same day if glucose is {lc(thr[2]['condition'])} "
                  f"(after hours {pcp['after_hours']}).", "small")

    doc.heading("6. Protein, fiber and fluids", 1)
    doc.bullets([
        f"<b>{dg.esc(pr['summary_line'])}</b> {dg.esc(pr['details'])}",
        f"<b>{dg.esc(fb['summary_line'])}</b> {dg.esc(fb['details'])}",
        f"<b>{dg.esc(fl['summary_line'])}</b> {dg.esc(fl['details'])}",
    ])
    F("diet.protein", "diet", pr["summary_line"], target_g_per_day=pr["target_g_per_day"])
    F("diet.fiber", "diet", fb["summary_line"], target_g_per_day=fb["target_g_per_day"])
    F("diet.fluids", "diet", fl["summary_line"], target_cups="6-8", target_oz="48-64")

    doc.heading("7. Sample one-day menu", 1)
    sm = diet["diet.sample_menu"]
    menu_rows = []
    for m in sm["meals"]:
        label = times12(m["meal"])
        menu_rows.append([label, m["items"], str(m["carb_g"]), str(m["sodium_mg"])])
    doc.table(menu_rows, header=["Meal", "Menu (approximate portions)", "Carb (g)", "Sodium (mg)"],
              col_widths=[0.17, 0.59, 0.11, 0.13], font_size=8.2, align=["left", "left", "right", "right"])
    totals = "Day totals: " + sm["day_totals"] + "."
    doc.paragraph(totals, "bold", fontSize=8.8)
    F("diet.sample_menu", "diet", sm["day_totals"], meals=sm["meals"], day_totals=sm["day_totals"],
      approximate=sm["approximate"])

    doc.heading("8. Foods to choose and foods to limit", 1)
    choose_limit = [
        ["Whole grains: oatmeal, brown rice, whole-wheat bread", "Sweets and sweetened drinks"],
        ["Beans, lentils, tofu, eggs, plain Greek yogurt, cheese", "Deli meats, canned soups, frozen dinners"],
        ["Chicken, turkey and fish (never shellfish)", "Pickles, soy sauce and restaurant food"],
        ["Fresh or frozen vegetables; whole fruit with the skin", "Juice (save it for treating low blood sugar)"],
        ["Water; decaf coffee or herbal tea after breakfast", "Salt shaker at the table (a pinch in cooking only)"],
        ["Salt-free herb and spice blends (no potassium chloride)", "Grapefruit juice, potassium salt substitutes, alcohol"],
    ]
    doc.table(choose_limit, header=["Choose more often", "Limit or avoid"], col_widths=[0.5, 0.5], font_size=8.2)

    doc.heading("9. Food likes and dislikes", 1)
    pref_label = {"like": "Likes", "dislike": "Dislikes", "habit": "Habit"}
    food_rows = [[f["item"], pref_label[f["preference"]], f.get("notes", "")] for f in foods]
    doc.table(food_rows, header=["Food", "Preference", "Notes"], col_widths=[0.45, 0.12, 0.43], font_size=8.0)
    for f in foods:
        F(f["fact_id"], "food_preference", f"{f['item']} {pref_label[f['preference']]}",
          item=f["item"], preference=f["preference"], notes=f.get("notes"))

    doc.heading("Next visit and questions", 2)
    doc.paragraph(f"<b>{dg.esc(fu_line)}.</b> Caregiver sets up the tablet at {t12('13:25')}. "
                  f"{dg.esc(appt['prep'])}.")
    doc.paragraph(f"Questions about this plan? Call {rd['name']} at {rd['phone']} or email {rd['email']}. "
                  f"For blood sugar or medicine questions call {pcp['name']} at {pcp['phone']}.", "small")

    pages = doc.build()
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=doc_date,
                author=author, facts=facts)
    print(f"{plan['filename']}: {pages} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
