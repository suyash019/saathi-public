"""emergency_info: one-page "fridge sheet" emergency information for 911 / EMS (typed PDF).

Juniper Lane Home Care (Synthetic), prepared by the RN care manager on 2026-11-25 before the
live-in caregiver starts. Layout follows the common county "Vial of Life" / "File of Life"
refrigerator-sheet pattern (identity, code status and directives, allergies, conditions,
medications, contacts, physicians, pharmacy, preferred hospital, insurance, home access notes),
recreated in the agency's own design. Every patient fact comes from canonical/maya.json.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import docgen as dg  # noqa: E402
import _w4_common as w4  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.styles import ParagraphStyle  # noqa: E402
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle  # noqa: E402

DOC_ID = "emergency_info"

RED = colors.HexColor("#A61B1B")
RED_TINT = colors.HexColor("#FBECEC")
NAVY = colors.HexColor("#1F3B5C")
NAVY_TINT = colors.HexColor("#E8EEF5")
GREEN = colors.HexColor("#2F5D50")
LABEL_BG = colors.HexColor("#EEF1EF")

FS = 7.1          # table / body font size
GAP = 3.0         # space between blocks
TIGHT = [("TOPPADDING", (0, 0), (-1, -1), 1.0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.6),
         ("LEFTPADDING", (0, 0), (-1, -1), 3.5), ("RIGHTPADDING", (0, 0), (-1, -1), 3.5)]

# Short "what it is for" wording for the fridge sheet (paraphrases canonical "purpose").
PURPOSE_SHORT = {
    "med.metformin": "Diabetes",
    "med.glipizide": "Diabetes - can cause low blood sugar",
    "med.lisinopril": "High blood pressure",
    "med.simvastatin": "Cholesterol",
    "med.aspirin": "Prevent blood clots after surgery",
    "med.acetaminophen": "Knee and arthritis pain",
    "med.oxycodone": "Severe knee pain (C-II, locked box)",
    "med.senna_docusate": "Constipation (while on oxycodone)",
    "med.vitamin_d3": "Vitamin D supplement",
    "med.epinephrine": "Anaphylaxis (peanut or shellfish)",
}


def fit(label: str, texts, width: float, size: float = FS, bold: bool = False) -> None:
    """Cells that carry a quoted fact must stay on one line."""
    w4.check_fit(label, texts, width, size, "Helvetica-Bold" if bold else "Helvetica", pad=7.5)


def main() -> int:
    c = dg.load_canonical()
    ix = w4.index(c)
    plan = next(x for x in c["documents"] if x["doc_id"] == DOC_ID)
    date = plan["document_date"]
    p = c["patient"]
    ag = c["agency"]
    author = plan["author_person"]
    path = dg.packet_path(plan["filename"])
    meds = {m["fact_id"]: m for m in c["medications"]}
    fs = c["functional_status"]
    ad = c["advance_directives"]
    cg = c["caregiver"]

    # One-page sheet: no page numbers or form footer line, so the bottom margin only clears the banner.
    doc = dg.DocBuilder(
        path, title="Emergency Information Sheet", author=f"{author}, {ag['name']}",
        subject="Emergency information for 911 / EMS - keep on the refrigerator door", document_date=date,
        letterhead=None, page_numbers=False, margins=(26, 26, 22, 34), font_size=FS)
    W = doc.width
    facts: list[dict] = []
    F = facts.append

    hdr_st = ParagraphStyle("eh", fontName="Helvetica-Bold", fontSize=FS + 0.3, leading=(FS + 0.3) * 1.2,
                            textColor=colors.white)

    def H(*texts):
        return [Paragraph(dg.esc(t), hdr_st) for t in texts]

    def table(rows, widths, header=None, extra=(), markup="auto", label_col=False):
        style = list(TIGHT) + list(extra)
        if label_col:
            start = 1 if header else 0
            style.append(("BACKGROUND", (0, start), (0, -1), LABEL_BG))
        doc.table(rows, header=header, col_widths=widths, font_size=FS, zebra=not label_col,
                  header_bg=GREEN, markup=markup, extra_style=style)

    def boxed(paras, border, bg):
        t = Table([[paras]], colWidths=[W])
        t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 1.2, border), ("BACKGROUND", (0, 0), (-1, -1), bg),
                               ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                               ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5)]))
        doc.add(Spacer(1, GAP), t)

    # ------------------------------------------------------------------ header band
    def header(cv, w, h):
        cv.setFillColor(RED)
        cv.roundRect(0, 0, w, h, 4, stroke=0, fill=1)
        dg.draw_logo(cv, "heart", 8, 5, 24, color=colors.white, accent=colors.HexColor("#F4C7C7"))
        cv.setFillColor(colors.white)
        cv.setFont("Helvetica-Bold", 16.5)
        cv.drawString(40, h - 18.5, "EMERGENCY INFORMATION SHEET")
        cv.setFont("Helvetica", 7.6)
        cv.drawString(40, 6, "For 911 / EMS responders - keep on the refrigerator door with the MOLST")
        cv.setFont("Helvetica-Bold", 9)
        cv.drawRightString(w - 8, h - 17, f"Updated {w4.d(date)}")
        cv.setFont("Helvetica-Bold", 7.6)
        cv.drawRightString(w - 8, 6, "IN AN EMERGENCY CALL 911 FIRST")
    doc.add(dg.drawing_flowable(W, 33, header))
    agency_line = (f"{ag['name']}  |  {ag['address']}  |  Office {ag['phone']}  |  "
                   f"24-hour on-call {ag['after_hours_on_call']}  |  JLHC Form EI-300 (Rev. 03/2026)")
    doc.paragraph(agency_line, style="small", fontSize=6.7, leading=8, spaceBefore=3, spaceAfter=0,
                  textColor=colors.HexColor("#333333"))
    agency_quote = (f"{ag['name']} | {ag['address']} | Office {ag['phone']} | "
                    f"24-hour on-call {ag['after_hours_on_call']}")
    F(dg.fact("agency.juniper_lane", "agency", agency_quote, name=ag["name"], address=ag["address"],
              phone=ag["phone"], after_hours_on_call=ag["after_hours_on_call"]))

    # ------------------------------------------------------------------ patient
    hw = p["height_weight"]
    ph = p["phone"]
    addr = p["address"]
    pay = p["payer"]
    name_text = f"{p['full_name']} (goes by {p['preferred_name']})"
    dob_text = f"{p['dob_display']} (age {p['age']})"
    hw_text = f"{hw['height']}; {hw['weight']} on {w4.d(hw['weight_date'])}"
    ins_text = f"{pay['primary']} - {pay['medicare_number']}"
    sup_text = pay["supplement"].split(", member ID")[0]
    lw = 62
    vw = W / 3 - lw
    rows = [
        ["Name", name_text, "Date of birth", dob_text, "Sex", p["sex"]],
        ["Address", addr["single_line"], "", "", "Home phone", ph["home"]],
        ["Cross streets", addr["cross_street_for_ems"], "", "", "Mobile", ph["mobile"]],
        ["Height / weight", hw_text, "", "", "Language", f"{p['language']} (no interpreter)"],
        ["Insurance", f"{ins_text}; {sup_text}", "", "", "", ""],
    ]
    fit("patient.span2", [addr["single_line"], addr["cross_street_for_ems"], hw_text], W / 3 + vw)
    fit("patient.span3", [f"{ins_text}; {sup_text}"], W - lw)
    fit("patient.cell", [name_text, dob_text, ph["home"], f"{p['language']} (no interpreter)"], vw)
    cells = [[(f"<b>{dg.esc(v)}</b>" if k % 2 == 0 and v else dg.esc(v)) for k, v in enumerate(r)] for r in rows]
    hdr = H("PATIENT") + [""] * 5
    span = [("SPAN", (0, 0), (-1, 0))]
    span += [("SPAN", (1, r), (3, r)) for r in range(2, 5)] + [("SPAN", (1, 5), (5, 5))]
    lab = [("BACKGROUND", (k, 1), (k, -1), LABEL_BG) for k in (0, 2, 4)]
    lab += [("BACKGROUND", (2, r), (3, r), colors.white) for r in range(2, 6)]
    lab += [("BACKGROUND", (4, 5), (5, 5), colors.white)]
    table(cells, [lw, vw, lw, vw, lw, vw], header=hdr, markup=True, extra=span + lab)
    F(dg.fact("patient.identity", "patient", f"Name {name_text} Date of birth {dob_text}",
              full_name=p["full_name"], preferred_name=p["preferred_name"], dob=p["dob"], age=p["age"],
              sex=p["sex"]))
    F(dg.fact("patient.address", "patient", f"Address {addr['single_line']}", street=addr["street"],
              city=addr["city"], state=addr["state"], zip=addr["zip"],
              cross_streets=addr["cross_street_for_ems"]))
    F(dg.fact("patient.phone", "patient", f"Home phone {ph['home']}", home=ph["home"], mobile=ph["mobile"]))
    F(dg.fact("patient.height_weight", "patient", f"Height / weight {hw_text}", height=hw["height"],
              weight=hw["weight"], weight_date=hw["weight_date"]))
    F(dg.fact("patient.payer", "patient", f"Insurance {ins_text}", primary=pay["primary"],
              medicare_number=pay["medicare_number"], supplement=sup_text))

    # ------------------------------------------------------------------ code status / directives
    cs = p["code_status"]
    hcp, molst = ad["health_care_proxy"], ad["molst"]
    detail = cs["detail"].split(" (MOLST")[0]
    big = doc.style("bold", fontSize=12, leading=14, textColor=NAVY, spaceAfter=0)
    body = doc.style("body", fontSize=7.4, leading=9.1, spaceAfter=0)
    boxed([
        Paragraph(f"CODE STATUS: {dg.esc(cs['value'].upper())}", big),
        Paragraph(f"<b>{dg.esc(detail)}.</b>", body),
        Paragraph(dg.esc(w4.us(molst["summary_line"])), body),
        Paragraph(dg.esc(hcp["summary_line"]), body),
    ], NAVY, NAVY_TINT)
    F(dg.fact("patient.code_status", "patient", f"CODE STATUS: {cs['value'].upper()} {detail}",
              value=cs["value"], detail=detail, molst_signed=molst["date_signed"]))
    F(dg.fact("advance.molst", "advance_directive", w4.us(molst["summary_line"]),
              date_signed=molst["date_signed"], section_a=molst["section_a"], section_b=molst["section_b"],
              section_c=molst["section_c"], location="Original on the refrigerator door"))
    F(dg.fact("advance.health_care_proxy", "advance_directive", hcp["summary_line"], agent=hcp["agent"],
              agent_phone=ix["contact.leah_park"]["phone_mobile"], alternate_agent=hcp["alternate_agent"]))

    # ------------------------------------------------------------------ allergies
    al = {a["fact_id"]: a for a in c["allergies"]}
    ana = ix["safety.anaphylaxis"]
    epi = meds["med.epinephrine"]
    red_title = doc.style("bold", fontSize=10, leading=12, textColor=RED, spaceAfter=0)

    def al_line(fid: str, extra: str) -> Paragraph:
        head, rest = al[fid]["summary_line"].split(" - ", 1)
        return Paragraph(f"<b>{dg.esc(head.upper())}</b> - {dg.esc(rest)}. {dg.esc(extra)}", body)

    ana_head, ana_rest = ana["summary_line"].split(": ", 1)
    exp = epi["device_expiration"]
    epi_loc = ("Epinephrine 0.3 mg auto-injector twin pack: red zippered pouch on the kitchen counter next to the "
               f"refrigerator (expires {exp[5:]}/{exp[:4]}).")
    boxed([
        Paragraph("ALLERGIES", red_title),
        al_line("allergy.peanut", "Strict avoidance, including peanut oil."),
        al_line("allergy.shellfish", "Avoids all shellfish: shrimp, crab, lobster, clams, mussels, oysters, scallops."),
        al_line("allergy.penicillin", "Received cefazolin for surgery on 11/10/2026 without reaction."),
        Paragraph(f"<b>{dg.esc(ana_head)}:</b> {dg.esc(ana_rest)}", body),
        Paragraph(dg.esc(epi_loc), body),
    ], RED, RED_TINT)
    for fid in ("allergy.peanut", "allergy.shellfish", "allergy.penicillin"):
        a = al[fid]
        F(dg.fact(fid, "allergy", a["summary_line"], allergen=a["allergen"], type=a["type"],
                  severity=a["severity"], reaction=a["reaction"]))
    F(dg.fact("safety.anaphylaxis", "safety", ana["summary_line"], epinephrine_dose="0.3 mg",
              second_dose_after_minutes=5, call_911=True))

    # ------------------------------------------------------------------ conditions
    cond = {x["fact_id"]: x for x in c["conditions"]}
    ctext = {
        "condition.t2dm": f"{cond['condition.t2dm']['name']} (since {cond['condition.t2dm']['onset']})",
        "condition.htn": f"{cond['condition.htn']['name']} (since {cond['condition.htn']['onset']})",
        "condition.tka_aftercare": (f"{cond['condition.tka_aftercare']['name']} "
                                    f"(surgery {w4.d(cond['condition.tka_aftercare']['onset'])})"),
        "condition.postop_anemia": (f"{cond['condition.postop_anemia']['name']} "
                                    f"({cond['condition.postop_anemia']['status'].lower()})"),
        "condition.oa": cond["condition.oa"]["name"],
        "condition.vitd_insufficiency": cond["condition.vitd_insufficiency"]["name"],
    }
    order = [("condition.tka_aftercare", "condition.t2dm"), ("condition.postop_anemia", "condition.htn"),
             ("condition.oa", "condition.vitd_insufficiency")]
    fit("conditions", list(ctext.values()), W / 2)
    doc.spacer(GAP)
    table([[ctext[a], ctext[b]] for a, b in order], [W / 2, W / 2], header=H("MEDICAL CONDITIONS") + [""],
          extra=[("SPAN", (0, 0), (-1, 0))])
    for fid, txt in ctext.items():
        x = cond[fid]
        F(dg.fact(fid, "condition", txt, name=x["name"], icd10=x["icd10"], onset=x["onset"], status=x["status"]))

    # ------------------------------------------------------------------ medications
    def dose_route(m: dict) -> str:
        if m["fact_id"] == "med.epinephrine":
            return f"{m['dose'].split(' (')[0]} IM, outer thigh"
        return f"{m['dose']} {m['route']}"

    def when(m: dict) -> str:
        fid = m["fact_id"]
        if fid == "med.oxycodone":
            return f"Every {m['prn_min_interval_hours']} h as needed (max {m['prn_max_doses_per_day']} in 24 h)"
        if fid == "med.epinephrine":
            return "As needed; may repeat once in 5 min"
        t = ", ".join(m["times"])
        if fid == "med.aspirin":
            return f"{t} - last dose {w4.d(m['end_date'])} PM"
        return t

    widths = [186, 106, 132, W - 424]
    mrows = []
    order_m = ["med.metformin", "med.glipizide", "med.lisinopril", "med.simvastatin", "med.aspirin",
               "med.acetaminophen", "med.oxycodone", "med.senna_docusate", "med.vitamin_d3", "med.epinephrine"]
    for fid in order_m:
        m = meds[fid]
        row = [m["name"], dose_route(m), when(m), PURPOSE_SHORT[fid]]
        for k, lab_ in enumerate(("name", "dose", "when", "for")):
            fit(f"med.{lab_}", [row[k]], widths[k])
        mrows.append(row)
        extra = {"end_date": m["end_date"]} if m.get("end_date") else {}
        if m["prn"]:
            extra["max_doses_per_day"] = m["prn_max_doses_per_day"]
        F(dg.fact(fid, "medication", f"{row[0]} {row[1]} {row[2]}", name=m["name"], dose=m["dose"],
                  route=m["route"], times=m["times"], prn=m["prn"], frequency=m["frequency"], **extra))
    doc.spacer(GAP)
    table(mrows, widths, header=H(f"MEDICATIONS (as of {w4.d(date)})", "Dose / route", "When (24-hour clock)",
                                  "For"))
    doc.paragraph("Maya takes her own medicines from the weekly AM/PM organizer filled by the home health nurse. "
                  "Acetaminophen limit 3,000 mg in 24 hours from all sources.", style="small", fontSize=6.7, leading=8, spaceBefore=1, spaceAfter=0)

    # ------------------------------------------------------------------ contacts
    leah, ruth = ix["contact.leah_park"], ix["contact.ruth_okafor"]
    dan, alert = ix["contact.daniel_park"], ix["contact.medical_alert"]
    widths = [170, 170, 60, W - 400]
    crows = [
        [f"1. {leah['name']}", leah["relationship"], leah["phone_mobile"],
         f"Work {leah['phone_work']}; any time for emergencies"],
        [f"2. {ruth['name']}", ruth["relationship"], ruth["phone_mobile"],
         f"Home {ruth['phone_home']}; keeps a spare house key"],
        [f"3. {dan['name']}", dan["relationship"], dan["phone_mobile"], "Durham, NC (with Leah)"],
        [f"4. {alert['name']}", alert["relationship"], alert["phone"], f"Account {alert['account']}"],
    ]
    for k in range(4):
        fit(f"contact.{k}", [r[k] for r in crows], widths[k])
    doc.spacer(GAP)
    table(crows, widths, header=H("EMERGENCY CONTACTS", "Relationship", "Phone", "Other"))
    for r, x, fid in zip(crows, (leah, ruth, dan, alert),
                         ("contact.leah_park", "contact.ruth_okafor", "contact.daniel_park", "contact.medical_alert")):
        fields = {"name": x["name"], "relationship": x["relationship"], "phone": r[2], "priority": x["priority"]}
        if fid == "contact.medical_alert":
            fields["account"] = x["account"]
        F(dg.fact(fid, "contact", " ".join(r[:3]), **fields))

    # ------------------------------------------------------------------ care team
    pcp, orth = ix["provider.pcp_lindqvist"], ix["provider.ortho_feldhaus"]
    hh, rx = ix["provider.home_health_thistlewood"], ix["provider.pharmacy_cobblestone"]
    hosp, cm = ix["provider.hospital_wrenfield"], ix["provider.care_manager_bellamy"]
    team = [
        ("provider.pcp_lindqvist", "Primary care physician", pcp["name"], pcp["phone"], pcp["after_hours"],
         pcp["organization"]),
        ("provider.ortho_feldhaus", "Orthopedic surgeon", orth["name"], orth["phone"], orth["after_hours"],
         orth["organization"]),
        ("provider.hospital_wrenfield", "Preferred hospital", hosp["name"], hosp["phone"], "",
         f"{hosp['address'].rsplit(',', 1)[0]}; MRN {p['mrn']}"),
        ("provider.pharmacy_cobblestone", "Pharmacy", rx["name"], rx["phone"], "",
         f"{rx['address'].split(',')[0]}; refill line {rx['refill_line']}"),
        ("provider.home_health_thistlewood", "Home health (nurse, PT)", hh["name"], hh["phone"], hh["after_hours"],
         "24-hour nurse line; skilled nursing and PT"),
        ("provider.care_manager_bellamy", "Agency care manager", cm["name"], cm["phone"], ag["after_hours_on_call"],
         f"{ag['name']} on-call line"),
    ]
    widths = [92, 168, 58, 58, W - 376]
    for k in range(5):
        fit(f"team.{k}", [t[k + 1] for t in team], widths[k])
    doc.spacer(GAP)
    table([list(t[1:]) for t in team], widths, header=H("CARE TEAM", "Name", "Phone", "After hours", "Details"))
    for fid, role, name, phone, _, _ in team:
        F(dg.fact(fid, "provider", f"{role} {name} {phone}", role=role, name=name, phone=phone))

    # ------------------------------------------------------------------ responder notes / plan / access
    mob, cog, hear = fs["mobility"], fs["cognition"], fs["hearing"]
    hypo, dvt = ix["safety.hypoglycemia"], ix["safety.dvt_pe"]
    plan_s = ix["safety.emergency_plan"]
    measures = plan_s["measures"]
    steps = ix["safety.home_steps"]
    entry = (measures[0].replace("Address for 911: ", "") + ". Use the front entry: 3 steps with a sturdy handrail on "
             "the right going up (side door not used). " + measures[3] + ".")
    household = (f"Maya sleeps in the first-floor bedroom. Daughter Leah is staying through {w4.d('2026-11-29')}. "
                 f"Live-in caregiver {cg['name']} ({cg['phone']}) from Monday {w4.d(cg['start_date'])}, Monday 07:00 "
                 "to Saturday 07:00; weekend relief caregiver Saturday 07:00 to Monday 07:00. "
                 f"Pets: {p['living_situation']['pets'].lower()}.")
    notes = [
        ("Emergency plan", plan_s["summary_line"]),
        ("Cognition", w4.us(cog["summary_line"])),
        ("Hearing", hear["summary_line"]),
        ("Mobility", mob["summary_line"]),
        ("Low blood sugar", hypo["summary_line"] + " Glucose tablets: kitchen drawer and nightstand."),
        ("Blood clot signs", dvt["summary_line"]),
        ("Address / entry", entry),
        ("In the home", household),
    ]
    doc.spacer(GAP)
    table([[f"<b>{dg.esc(k)}</b>", dg.esc(v)] for k, v in notes], [68, W - 68],
          header=H("IMPORTANT FOR RESPONDERS AND CAREGIVERS") + [""], markup=True, label_col=True,
          extra=[("SPAN", (0, 0), (-1, 0))])
    F(dg.fact("safety.emergency_plan", "safety", plan_s["summary_line"], first_call="911",
              agency_on_call=ag["after_hours_on_call"], family_phone=leah["phone_mobile"], code_status=cs["value"]))
    F(dg.fact("func.cognition", "functional_status", w4.us(cog["summary_line"]), status="Cognitively intact",
              mini_cog="5 of 5", mini_cog_date="2026-11-13"))
    F(dg.fact("func.hearing", "functional_status", hear["summary_line"], hearing_aids=False))
    F(dg.fact("func.mobility", "functional_status", mob["summary_line"], device=mob["device"],
              transfers=mob["transfers"], stairs=mob["stairs"]))
    F(dg.fact("safety.hypoglycemia", "safety", hypo["summary_line"], threshold_mg_dl=70, rule="15-15"))
    F(dg.fact("safety.dvt_pe", "safety", dvt["summary_line"]))
    F(dg.fact("caregiver.profile", "caregiver", f"Live-in caregiver {cg['name']} ({cg['phone']})", name=cg["name"],
              phone=cg["phone"], start_date=cg["start_date"], start_time=cg["start_time"]))

    doc.paragraph(f"Prepared {w4.d(date)} by {author}, Care Manager, {ag['name']} ({cm['phone']}). Update this "
                  "sheet whenever medicines, contacts or code status change.",
                  style="tiny", fontSize=6.5, leading=7.8, spaceBefore=2.5, spaceAfter=0)

    n = doc.build()
    print(f"built {path.name}: {n} page(s)")
    if n != 1:
        for i in range(1, n + 1):
            dg.preview_png(path, dg.SCRATCH_DIR / "w4" / f"{DOC_ID}_p{i}.png", page=i, dpi=100)
        raise SystemExit(f"layout: emergency sheet must be one page, got {n}")
    dg.preview_png(path, dg.SCRATCH_DIR / "w4" / f"{DOC_ID}_p1.png", dpi=100)
    dg.finalize(DOC_ID, path=path, title=plan["title"], category="emergency_information", document_date=date,
                author=f"{author}, {ag['name']}", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
