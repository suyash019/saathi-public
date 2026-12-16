"""discharge_summary: hospital discharge summary after right total knee arthroplasty.

SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use.
Typed PDF from Wrenfield Regional Medical Center (Synthetic), written by the orthopaedic
PA on the day of discharge (2026-11-12). Every patient fact is read from the canonical
profile (tools/docgen/canonical/maya.json); the manifest quotes each assigned fact_id.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
from reportlab.lib.styles import ParagraphStyle  # noqa: E402
from reportlab.platypus import Paragraph  # noqa: E402

DOC_ID = "discharge_summary"
CATEGORY = "hospital_discharge_summary"

ENTITY = {"patient": "patient", "condition": "condition", "history": "history", "allergy": "allergy",
          "med": "medication", "diet": "diet", "pt": "physical_therapy", "monitor": "monitoring",
          "safety": "safety", "appt": "appointment", "func": "functional_status",
          "advance": "advance_directive", "provider": "provider", "goal": "goal"}


def by_id(items, fid):
    for it in items:
        if it.get("fact_id") == fid:
            return it
    raise KeyError(fid)


BULLET = "▪"


def bullets(doc, items, markup=False, size=None):
    """Bulleted list with an inline square bullet (extracts cleanly with the Arial TTF)."""
    from reportlab.pdfbase.pdfmetrics import stringWidth
    st0 = doc.style("body") if size is None else doc.style("body", fontSize=size)
    lead = stringWidth(BULLET + "  ", st0.fontName, st0.fontSize)
    st = doc.style("body", leftIndent=lead + 2, firstLineIndent=-lead, spaceAfter=1.5,
                   **({"fontSize": size} if size else {}))
    for it in items:
        body = it if markup else dg.esc(it)
        doc.add(Paragraph(f"{BULLET}&nbsp;&nbsp;{body}", st))


def kv_grid(doc, rows, label_w=84, font_size=8.1):
    """Label/value grid. rows: [[(label, value)], [(label, value), (label, value)], ...];
    a one-pair row spans the full width. Label cells are shaded, value cells white."""
    from reportlab.platypus import Table, TableStyle
    lab = ParagraphStyle("kvl", fontName=doc.bold_font, fontSize=font_size - 0.9,
                         leading=(font_size - 0.9) * 1.22, textColor=dg.to_color("#333333"))
    val = ParagraphStyle("kvv", fontName=doc.base_font, fontSize=font_size, leading=font_size * 1.22)
    half = doc.width / 2
    widths = [label_w, half - label_w, label_w, half - label_w]
    data, cmds = [], [("VALIGN", (0, 0), (-1, -1), "TOP"),
                      ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                      ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                      ("GRID", (0, 0), (-1, -1), 0.4, dg.to_color("#8A8A8A"))]
    shade = dg.to_color("#E4EAF2")
    for r, pairs in enumerate(rows):
        if len(pairs) == 1:
            (l1, v1), = pairs
            data.append([Paragraph(dg.esc(l1), lab), Paragraph(dg.esc(v1), val), "", ""])
            cmds += [("SPAN", (1, r), (3, r)), ("BACKGROUND", (0, r), (0, r), shade)]
        else:
            (l1, v1), (l2, v2) = pairs
            data.append([Paragraph(dg.esc(l1), lab), Paragraph(dg.esc(v1), val),
                         Paragraph(dg.esc(l2), lab), Paragraph(dg.esc(v2), val)])
            cmds += [("BACKGROUND", (0, r), (0, r), shade), ("BACKGROUND", (2, r), (2, r), shade)]
    t = Table(data, colWidths=widths)
    t.setStyle(TableStyle(cmds))
    doc.add(t)


def us(iso: str) -> str:
    return dg.fmt_date(iso, "us")


def us_dates(text: str) -> str:
    """Rewrite ISO dates (YYYY-MM-DD) inside canonical text as MM/DD/YYYY for printing."""
    import re
    return re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda m: f"{m[2]}/{m[3]}/{m[1]}", text)


def time12(hhmm: str) -> str:
    h, m = (int(x) for x in hhmm.split(":"))
    suffix = "AM" if h < 12 else "PM"
    h12 = h % 12 or 12
    return f"{h12}:{m:02d} {suffix}"


def main() -> int:
    c = dg.load_canonical()
    plan = next(d for d in c["documents"] if d["doc_id"] == DOC_ID)
    date = plan["document_date"]
    pt_ = c["patient"]
    hist = c["medical_history"]
    conds = c["conditions"]
    provs = c["providers"]
    meds = c["medications"]
    allergies = c["allergies"]
    diets = c["dietary_restrictions"]
    safety = c["safety_precautions"]
    appts = c["appointments"]
    pt_plan = c["pt_plan"]
    fs = c["functional_status"]
    adv = c["advance_directives"]

    hosp = by_id(provs, "provider.hospital_wrenfield")
    ortho = by_id(provs, "provider.ortho_feldhaus")
    pa = by_id(provs, "provider.ortho_pa_galloway")
    pcp = by_id(provs, "provider.pcp_lindqvist")
    hha = by_id(provs, "provider.home_health_thistlewood")
    pharm = by_id(provs, "provider.pharmacy_cobblestone")

    tka = by_id(hist, "history.right_tka")
    course = by_id(hist, "history.hospital_course")
    labs = by_id(hist, "history.labs_postop")
    preop = by_id(hist, "history.preop_visit")
    surg = by_id(hist, "history.other_surgeries")
    social = by_id(hist, "history.social")
    imm = by_id(hist, "history.immunizations")

    facts: list[dict] = []

    def F(fid: str, quote: str, **fields) -> str:
        facts.append(dg.fact(fid, ENTITY[fid.split(".")[0]], quote, fields=fields))
        return quote

    name = pt_["full_name"]
    last_first = f"{pt_['last_name'].upper()}, {pt_['first_name']} {pt_['middle_initial']}."
    path = dg.packet_path(plan["filename"])

    lh = dg.Letterhead(
        org=hosp["name"],
        department="Department of Orthopaedic Surgery - Joint Replacement Service",
        address_lines=[hosp["address"].split(", ", 1)[0], hosp["address"].split(", ", 1)[1]],
        phone=hosp["phone"], logo="cross", color="#123D6A", accent="#5B8FC7", style="classic",
        font="Arial")
    author = f"{pa['name']} (attending: {ortho['name']})"
    doc = dg.DocBuilder(
        path, title="Discharge Summary - Right Total Knee Arthroplasty", author=author,
        subject="Inpatient discharge summary (synthetic demonstration record)", document_date=date,
        letterhead=lh, base_font="Arial", font_size=8.6, accent="#123D6A",
        running_header=f"{last_first}  |  MRN {pt_['mrn']}  |  DOB {pt_['dob_display']}  |  Discharge Summary",
        footer_left=f"{hosp['name']}  |  Discharge Summary  |  {last_first}  MRN {pt_['mrn']}",
        margins=(46, 46, 54, 58))
    W = doc.width

    # ------------------------------------------------------------------ title + demographics
    doc.title_block(
        "DISCHARGE SUMMARY",
        subtitle="Inpatient  |  Orthopaedic Surgery  |  Elective right total knee arthroplasty",
        meta=[("Admission date", us(course["admit_date"])),
              ("Discharge date", us(course["discharge_date"])),
              ("Length of stay", f"{course['length_of_stay_days']} days"),
              ("Encounter type", "Inpatient")])

    F("provider.hospital_wrenfield", hosp["name"], name=hosp["name"], address=hosp["address"],
      phone=hosp["phone"], role="Hospital where surgery and the 2026-11-10 to 2026-11-12 stay took place")

    addr = pt_["address"]
    phone = pt_["phone"]
    hw = pt_["height_weight"]
    payer = pt_["payer"]
    code = pt_["code_status"]
    age = pt_["age"]
    doc.heading("Patient Information", 1)
    kv_grid(doc, [
        [("Patient", name), ("MRN", pt_["mrn"])],
        [("Date of birth", f"{pt_['dob_display']} ({age} y)"), ("Sex", pt_["sex"])],
        [("Address", addr["single_line"])],
        [("Phone", f"Home {phone['home']}  |  Mobile {phone['mobile']}")],
        [("Language", f"{pt_['language']}; interpreter not needed"), ("Code status", code["value"])],
        [("Height / weight", f"{hw['height']}; {hw['weight']}; BMI {hw['bmi']}")],
        [("Primary insurance", f"{payer['primary']} - {payer['medicare_number']}")],
        [("Supplement", payer["supplement"])],
        [("Part D plan", payer["part_d"].split(", RxBIN")[0])],
        [("Attending", ortho["name"]), ("Author", pa["name"])],
        [("Primary care", f"{pcp['name']}, {pcp['organization']}, {pcp['phone']}")],
        [("Pharmacy", f"{pharm['name']}, {pharm['address']}, {pharm['phone']}")],
    ], label_w=80)

    F("patient.identity", name, full_name=name, dob=pt_["dob"], sex=pt_["sex"], mrn=pt_["mrn"], age=age)
    F("patient.address", addr["single_line"], street=addr["street"], city=addr["city"], state=addr["state"],
      zip=addr["zip"])
    F("patient.phone", f"Home {phone['home']} | Mobile {phone['mobile']}", home=phone["home"],
      mobile=phone["mobile"])
    F("patient.code_status", f"Code status {code['value']}", value=code["value"])
    F("patient.height_weight", f"{hw['height']}; {hw['weight']}; BMI {hw['bmi']}", height=hw["height"],
      weight=hw["weight"], bmi=hw["bmi"])
    F("patient.payer", f"{payer['primary']} - {payer['medicare_number']}", primary=payer["primary"],
      medicare_number=payer["medicare_number"], supplement=payer["supplement"],
      part_d=payer["part_d"].split(", RxBIN")[0])
    F("provider.pcp_lindqvist", f"{pcp['name']}, {pcp['organization']}, {pcp['phone']}", name=pcp["name"],
      organization=pcp["organization"], phone=pcp["phone"], role="Primary care physician")
    F("provider.pharmacy_cobblestone", f"{pharm['name']}, {pharm['address']}, {pharm['phone']}",
      name=pharm["name"], address=pharm["address"], phone=pharm["phone"])

    # ------------------------------------------------------------------ diagnoses
    doc.heading("Diagnoses", 1)
    oa = by_id(conds, "condition.oa")
    tka_after = by_id(conds, "condition.tka_aftercare")
    anemia = by_id(conds, "condition.postop_anemia")
    dm = by_id(conds, "condition.t2dm")
    htn = by_id(conds, "condition.htn")
    vitd = by_id(conds, "condition.vitd_insufficiency")
    principal = tka["indication"]  # End-stage primary osteoarthritis of the right knee
    rows = [
        [principal, "M17.11", "Principal; right TKA 11/10/2026"],
        [tka_after["name"], ", ".join(tka_after["icd10"]), tka_after["status"]],
        [anemia["name"], anemia["icd10"], f"{anemia['status']}; no transfusion"],
        [dm["name"], dm["icd10"], f"{dm['status']}; A1c {dm['last_a1c']['value']} ({us(dm['last_a1c']['date'])})"],
        [htn["name"], htn["icd10"], htn["status"]],
        [oa["name"], ", ".join(oa["icd10"]), oa["status"]],
        [vitd["name"], vitd["icd10"], vitd["status"]],
    ]
    doc.table(rows, header=["Diagnosis", "ICD-10-CM", "Status at discharge"], col_widths=[0.43, 0.22, 0.35],
              font_size=8.0, grid="horizontal")
    F("condition.tka_aftercare", f"{tka_after['name']} {', '.join(tka_after['icd10'])}", name=tka_after["name"],
      icd10=tka_after["icd10"], status=tka_after["status"])
    F("condition.postop_anemia", f"{anemia['name']} {anemia['icd10']}", name=anemia["name"],
      icd10=anemia["icd10"], status=anemia["status"], transfusion="None")
    F("condition.t2dm", f"{dm['name']} {dm['icd10']}", name=dm["name"], icd10=dm["icd10"], status=dm["status"],
      last_a1c=dm["last_a1c"]["value"], last_a1c_date=dm["last_a1c"]["date"])
    F("condition.htn", f"{htn['name']} {htn['icd10']}", name=htn["name"], icd10=htn["icd10"], status=htn["status"])
    F("condition.oa", f"{oa['name']} {', '.join(oa['icd10'])}", name=oa["name"], icd10=oa["icd10"],
      status=oa["status"], right_knee="M17.11 treated by right total knee arthroplasty 11/10/2026")
    F("condition.vitd_insufficiency", f"{vitd['name']} {vitd['icd10']}", name=vitd["name"], icd10=vitd["icd10"],
      status=vitd["status"])

    # ------------------------------------------------------------------ procedure
    doc.heading("Procedure", 1)
    proc_line = f"{us(tka['date'])}  {tka['procedure']}  -  Surgeon: {ortho['name']}"
    kv_grid(doc, [
        [("Procedure", proc_line)],
        [("Indication", tka["indication"])],
        [("Anesthesia", tka["anesthesia"])],
        [("Complications", tka["complications"])],
        [("Antibiotic prophylaxis", tka["antibiotic_prophylaxis"])],
    ], label_w=96)
    F("history.right_tka", f"{tka['procedure']} - Surgeon: {ortho['name']}", procedure=tka["procedure"],
      date=tka["date"], surgeon=ortho["name"], anesthesia=tka["anesthesia"], complications=tka["complications"])
    F("provider.ortho_feldhaus", f"Attending {ortho['name']}", name=ortho["name"], specialty=ortho["specialty"],
      role="Attending surgeon")

    # ------------------------------------------------------------------ hospital course
    doc.heading("Hospital Course", 1)
    doc.paragraph(
        f"{age}-year-old woman with type 2 diabetes, hypertension and end-stage primary osteoarthritis of the "
        f"right knee, admitted on {us(course['admit_date'])} for elective right total knee arthroplasty, "
        f"performed the same day without complication. {course['summary']}")
    F("history.hospital_course",
      "by discharge she walked 100 feet with a rolling walker with contact-guard assistance and climbed 3 steps "
      "with a rail",
      admit_date=course["admit_date"], discharge_date=course["discharge_date"],
      length_of_stay_days=course["length_of_stay_days"], disposition=course["disposition"],
      inpatient_glucose_range="142-214 mg/dL", aspirin_started="postoperative day 1")
    preop_res = {r["test"]: r["value"] for r in preop["results"]}
    doc.paragraph(
        f"Preoperative evaluation with {pcp['name']} on {us(preop['date'])}: medically cleared for surgery; "
        "MOLST completed.", style="body_tight")
    F("history.preop_visit", f"Preoperative evaluation with {pcp['name']} on {us(preop['date'])}: medically "
      "cleared for surgery; MOLST completed.", date=preop["date"], provider=pcp["name"],
      summary=preop["summary"], results=preop_res)

    doc.heading("Pertinent Laboratory Results", 3)
    post = {r["test"]: r["value"] for r in labs["results"]}
    order = ["Hemoglobin", "Hemoglobin A1c", "Creatinine", "eGFR", "Potassium", "Glucose"]
    lab_rows = [[t, post.get(t, "--"), preop_res.get(t, "--")] for t in order]
    doc.table(lab_rows, header=["Test", f"POD 1  {us(labs['date'])}", f"Pre-op (PCP)  {us(preop['date'])}"],
              col_widths=[0.34, 0.33, 0.33], font_size=8.1, grid="horizontal")
    F("history.labs_postop", f"Hemoglobin {post['Hemoglobin']} {preop_res['Hemoglobin']}", date=labs["date"],
      results=post)

    # ------------------------------------------------------------------ condition at discharge
    doc.heading("Condition at Discharge", 1)
    cog = fs["cognition"]
    kv_grid(doc, [
        [("Condition", "Stable")],
        [("Mental status", "Cognitively intact, alert and oriented; makes her own decisions")],
        [("Mobility", "Rolling walker with contact-guard assistance (100 feet); 3 steps with a rail; "
                      "weight bearing as tolerated, right leg")],
        [("Disposition", course["disposition"])],
        [("Support at home", "Daughter Leah M. Park staying with her after discharge")],
    ], label_w=96)
    F("func.cognition", "Cognitively intact, alert and oriented; makes her own decisions",
      status="Cognitively intact, alert and oriented", decision_making="Makes her own decisions")
    F("provider.home_health_thistlewood", hha["name"], name=hha["name"], phone=hha["phone"],
      services="Home health skilled nursing and physical therapy", start_of_care="2026-11-13")

    # ------------------------------------------------------------------ allergies
    doc.heading("Allergies", 1)
    a_rows = []
    for fid in ("allergy.peanut", "allergy.shellfish", "allergy.penicillin"):
        a = by_id(allergies, fid)
        note = us_dates(a.get("verification") or a.get("notes") or "")
        if fid == "allergy.shellfish":
            note = "Also avoids clams, mussels, oysters and scallops (allergist advice)"
        a_rows.append([a["summary_line"], a["type"].capitalize(), note])
        F(fid, a["summary_line"], allergen=a["allergen"], type=a["type"], reaction=a["reaction"],
          severity=a["severity"])
    doc.table(a_rows, header=["Allergen - reaction - severity", "Type", "Notes"], col_widths=[0.46, 0.1, 0.44],
              font_size=8.1, grid="horizontal", header_bg="#F6E3E3")

    # ------------------------------------------------------------------ medications
    doc.heading("Discharge Medication List", 1)
    doc.paragraph("Reconciled at discharge. Prescriptions for new medications sent electronically to "
                  f"{pharm['name']}. Do not take any other medicines, including over-the-counter pain "
                  "relievers, without checking with the surgeon's office.", style="small")
    cell = doc.style("cell", fontSize=8.4, leading=10.4)
    small = ParagraphStyle("medsmall", parent=cell, fontSize=7.3, leading=9,
                           textColor=dg.to_color("#444444"))
    tag_style = ParagraphStyle("tag", parent=cell, fontName=doc.bold_font, fontSize=7.4, alignment=1)
    groups = [
        ("START taking these medications", "NEW", ["med.aspirin", "med.acetaminophen", "med.oxycodone",
                                                    "med.senna_docusate"], "#E5F1E2"),
        ("RESUME these home medications (held in the hospital)", "RESUME", ["med.metformin", "med.glipizide"],
         "#FFF3D6"),
        ("CONTINUE these home medications (no change)", "CONTINUE", ["med.lisinopril", "med.simvastatin",
                                                                      "med.vitamin_d3", "med.epinephrine"],
         "#EEF1F6"),
    ]
    prescriber_name = {p["fact_id"]: p["name"] for p in provs}
    for title, tag, fids, bg in groups:
        doc.heading(title, 3)
        rows = []
        for fid in fids:
            m = by_id(meds, fid)
            main_text = f"{m['name']} - {m['sig']}"
            detail = [f"For: {m['purpose']}", f"Prescriber: {prescriber_name[m['prescriber_fact_id']]}"]
            if tag == "NEW":
                detail.append(f"Dispense: {m['quantity_dispensed']}, refills: {m['refills_remaining']}")
            if m.get("controlled_substance_schedule"):
                detail.append(f"Schedule {m['controlled_substance_schedule'].replace('C-', '')} controlled substance")
            if fid == "med.epinephrine":
                detail.append("Take it to every appointment and outing")
            rows.append([Paragraph(tag, tag_style),
                         [Paragraph(f"<b>{dg.esc(m['name'])}</b> - {dg.esc(m['sig'])}", cell),
                          Paragraph(dg.esc("  |  ".join(detail)), small)]])
            fields = {"name": m["name"], "dose": m["dose"], "route": m["route"], "frequency": m["frequency"],
                      "sig": m["sig"], "status_at_discharge": m["status_at_discharge"],
                      "purpose": m["purpose"], "prescriber": prescriber_name[m["prescriber_fact_id"]]}
            if m.get("end_date"):
                fields["end_date"] = m["end_date"]
            if m.get("prn"):
                fields["prn"] = True
            F(fid, main_text, **fields)
        doc.table(rows, col_widths=[58, W - 58], zebra=False, grid="horizontal",
                  extra_style=[("BACKGROUND", (0, 0), (0, -1), dg.to_color(bg))])
    doc.paragraph("STOP taking these medications: none.", style="small")

    # ------------------------------------------------------------------ diet
    doc.heading("Diet", 1)
    cc = by_id(diets, "diet.consistent_carb")
    na = by_id(diets, "diet.sodium_2000")
    pf = by_id(diets, "diet.peanut_free")
    sf = by_id(diets, "diet.shellfish_free")
    cc_line = (f"{cc['name']} (diabetic). Spread carbohydrate evenly through the day and keep meal times "
               "consistent. Do not skip meals, especially breakfast after the glipizide dose.")
    bullets(doc, [cc_line, na["summary_line"], pf["summary_line"] + " Read every label.", sf["summary_line"],
                 "Regular texture, thin liquids. No alcohol while taking oxycodone."])
    F("diet.consistent_carb", f"{cc['name']} (diabetic).", name=cc["name"],
      instructions="Spread carbohydrate evenly; consistent meal times; do not skip meals after glipizide")
    F("diet.sodium_2000", na["summary_line"], limit_mg_per_day=na["limit_mg_per_day"])
    F("diet.peanut_free", pf["summary_line"], name=pf["name"])
    F("diet.shellfish_free", sf["summary_line"], name=sf["name"])

    # ------------------------------------------------------------------ activity
    doc.heading("Activity, Weight Bearing and Precautions", 1)
    wb = pt_plan["weight_bearing"]
    prec = pt_plan["precautions"]
    ice = pt_plan["icing"]
    bullets(doc, [
        wb["summary_line"],
        prec["summary_line"],
        ice["summary_line"],
        pt_plan["elevation"]["summary_line"],
        "Ankle pumps 3 times a day and walk every 1-2 hours while awake to help prevent blood clots.",
        "Sit in firm chairs with armrests; wear supportive closed-back non-skid shoes or slippers.",
        "No driving until cleared by the surgeon. Continue the exercises taught by inpatient PT until home "
        "health PT begins.",
    ])
    F("pt.weight_bearing", wb["summary_line"], status=wb["status"], device="Rolling walker")
    F("pt.precautions", prec["summary_line"], items=prec["items"][:5])
    F("pt.icing", ice["summary_line"], duration_minutes=20, when="After each exercise session and PT visit, and as needed")

    # ------------------------------------------------------------------ wound care
    doc.heading("Wound Care", 1)
    inc = by_id(c["monitoring"], "monitor.incision")
    inf = by_id(safety, "safety.incision_infection")
    inc_line = ("Check the right knee incision every day; call the surgeon for temperature 101.0 F or higher "
                "or any incision change.")
    bullets(doc, [
        "Staples are in place; they will be removed at the 2-week postoperative visit.",
        inc_line,
        f"{inf['measures'][0]}. {inf['measures'][1]}.",
        "Do not soak the knee (no tub baths, hot tubs or swimming) until the surgeon clears the incision.",
    ])
    F("monitor.incision", "call the surgeon for temperature 101.0 F or higher or any incision change",
      frequency="Daily", fever_threshold="101.0 F", report_to="Surgeon's office")

    # ------------------------------------------------------------------ warning signs
    doc.heading("When to Call - Warning Signs", 1)
    dvt = by_id(safety, "safety.dvt_pe")
    bleed = by_id(safety, "safety.bleeding_aspirin")
    opi = by_id(safety, "safety.opioid")
    hypo = by_id(safety, "safety.hypoglycemia")
    peanut = by_id(allergies, "allergy.peanut")
    bullets(doc, [
        f"<b>Infection.</b> {dg.esc(inf['summary_line'])}",
        f"<b>Blood clots.</b> {dg.esc(dvt['summary_line'])}",
        f"<b>Bleeding.</b> {dg.esc(bleed['summary_line'])}",
        f"<b>Pain medicine.</b> {dg.esc(opi['summary_line'])}",
        f"<b>Glipizide.</b> {dg.esc(hypo['summary_line'])}",
        f"<b>Severe allergic reaction.</b> {dg.esc(peanut['action_plan'])}",
    ], markup=True)
    doc.paragraph(f"Surgeon's office {ortho['phone']} (after hours {ortho['after_hours']}). Call 911 for any "
                  "emergency.", style="small")
    F("safety.incision_infection", inf["summary_line"], fever_threshold="101.0 F", report_to="Surgeon")
    F("safety.dvt_pe", dvt["summary_line"], same_day="new calf pain, swelling, redness or warmth",
      call_911="sudden shortness of breath, chest pain or coughing up blood")
    F("safety.bleeding_aspirin", bleed["summary_line"], aspirin_through="2026-12-15",
      avoid="ibuprofen or naproxen")
    F("safety.opioid", opi["summary_line"], min_interval_hours=6, max_doses_per_day=3)

    # ------------------------------------------------------------------ follow-up
    doc.heading("Follow-up Appointments and Services", 1)
    a2 = by_id(appts, "appt.postop_2wk")
    a6 = by_id(appts, "appt.ortho_6wk")
    a2_line = (f"{a2['day']} {us(a2['date'])} at {time12(a2['time'])} - 2-week postoperative visit "
               f"(staple removal) with {pa['name']}")
    a6_line = (f"{a6['day']} {us(a6['date'])} at {time12(a6['time'])} (arrive {time12(a6['arrive_by'])} for "
               f"X-rays) - 6-week postoperative visit with {ortho['name']}")
    hh_line = (f"{hha['name']} - start of care visit at home {us('2026-11-13')}: skilled nursing and physical "
               f"therapy. Agency {hha['phone']}; 24-hour nurse line {hha['after_hours']}.")
    bullets(doc, [
        f"<b>{dg.esc(a2_line)}</b><br/>{dg.esc(a2['location'])}, {dg.esc(pa['phone'])}",
        f"<b>{dg.esc(a6_line)}</b><br/>{dg.esc(a6['location'])}, {dg.esc(ortho['phone'])}",
        dg.esc(hh_line),
        dg.esc(f"Primary care: post-hospital follow-up with {pcp['name']}, {pcp['organization']}, "
               f"{pcp['phone']}. Recommend CBC recheck (hemoglobin 10.9 g/dL on {us(labs['date'])}) and "
               "review of home glucose readings after metformin and glipizide were resumed."),
    ], markup=True)
    F("appt.postop_2wk", a2_line, date=a2["date"], time=a2["time"], provider=pa["name"],
      location=a2["location"], type=a2["type"])
    F("appt.ortho_6wk", a6_line, date=a6["date"], time=a6["time"], arrive_by=a6["arrive_by"],
      provider=ortho["name"], location=a6["location"], type=a6["type"])
    F("provider.ortho_pa_galloway", a2_line.split(" with ")[-1], name=pa["name"], role="Discharge summary author")

    # ------------------------------------------------------------------ DME
    doc.heading("Durable Medical Equipment", 1)
    dme = fs["dme"]
    dme_disch = ["Front-wheeled rolling walker", "Shower chair with back", "Handheld shower head",
                 "Raised toilet seat with arms", "Reacher", "Sock aid", "Long-handled sponge",
                 "Long-handled shoehorn", "Two reusable cold packs"]
    dme_disch = [d for d in dme_disch if d in dme["items"]]
    dme_line = "; ".join(dme_disch) + "."
    doc.paragraph(f"In the home or provided at discharge: {dme_line}")
    F("func.dme", dme_line, items=dme_disch)

    # ------------------------------------------------------------------ advance directives
    doc.heading("Advance Directives and Code Status", 1)
    hcp = adv["health_care_proxy"]
    molst = adv["molst"]
    hcp_line = (f"Health care proxy executed {us(hcp['executed_date'])}: agent Leah M. Park (daughter), "
                f"919-555-0143; alternate Daniel Park (son-in-law).")
    molst_line = (f"MOLST signed {us(molst['date_signed'])} with {pcp['name']}: {molst['section_a']}; "
                  f"{molst['section_b'].lower()}; {molst['section_c'].lower()}.")
    bullets(doc, [
        f"Code status: {code['value']} - {code['detail'].replace('2026-10-27', us('2026-10-27'))}.",
        molst_line,
        hcp_line + f" Witnessed by {hcp['witnesses'][0]} and {hcp['witnesses'][1]}; replaces the 2009 proxy. "
                   "Copy scanned to the chart.",
    ])
    F("advance.health_care_proxy", hcp_line, agent=hcp["agent"], alternate_agent=hcp["alternate_agent"],
      executed_date=hcp["executed_date"], agent_phone="919-555-0143")
    F("advance.molst", molst_line, date_signed=molst["date_signed"], section_a=molst["section_a"],
      section_b=molst["section_b"], section_c=molst["section_c"])

    # ------------------------------------------------------------------ history
    doc.heading("Other History", 1)
    imm_items = [us_dates(x) for x in imm["items"]]
    imm_line = "; ".join(imm_items) + "."
    social_line = (f"{social['marital']}. {social['occupation']}. Tobacco: {social['tobacco'].lower()}. "
                   f"Alcohol: {social['alcohol'][0].lower()}{social['alcohol'][1:]}. Driving: "
                   f"{social['driving'][0].lower()}{social['driving'][1:]}.")
    kv_grid(doc, [
        [("Past surgical", "; ".join(surg["items"]) + "; right total knee arthroplasty (11/10/2026).")],
        [("Social", social_line)],
        [("Immunizations", imm_line)],
    ], label_w=96)
    F("history.other_surgeries", "; ".join(surg["items"]), items=surg["items"])
    F("history.social", f"Tobacco: {social['tobacco'].lower()}", marital=social["marital"],
      occupation=social["occupation"], tobacco=social["tobacco"], alcohol=social["alcohol"],
      driving=social["driving"])
    F("history.immunizations", "; ".join(imm_items[:2]), items=imm_items)

    # ------------------------------------------------------------------ signatures
    doc.spacer(4)
    with doc.keep_together():
        doc.heading("Signatures", 2)
        doc.paragraph(f"Prepared by {pa['name']}, Orthopaedic Surgery, on {us(date)}. "
                      f"Attending attestation: I saw and examined the patient on the day of discharge, reviewed "
                      f"this summary and agree with the plan. {ortho['name']}, {us(date)}.", style="small")
        doc.signature([
            {"label": "Physician assistant", "signature": pa["name"].replace(", PA-C", ""),
             "name": pa["name"], "date": us(date)},
            {"label": "Attending surgeon", "signature": "M. T. Feldhaus", "name": ortho["name"], "date": us(date)},
        ])
        doc.paragraph(f"cc: {pcp['name']} (PCP), fax {pcp['fax']}  |  {hha['name']}, fax {hha['fax']}  |  "
                      "Patient copy", style="tiny")
    pages = doc.build()
    print(f"built {path.name}: {pages} pages")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=date,
                author=author, facts=facts)
    for p in range(1, pages + 1):
        dg.preview_png(path, dg.SCRATCH_DIR / "w1_previews" / f"{DOC_ID}_p{p}.png", page=p, dpi=90)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
