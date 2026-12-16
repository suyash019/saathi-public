"""home_health_485: Form CMS-485 Home Health Certification and Plan of Care (official form).

SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use.
The blank form (official_forms/CMS-485.pdf, downloaded from cms.gov; see SOURCES.md) is
filled by drawing typed values into the page content (docgen.overlay_on_official_form);
no AcroForm values are used and the output has no form fields. Every patient fact comes
from the canonical profile (tools/docgen/canonical/maya.json).

Coordinates below are PDF points from the bottom-left of the blank form, measured from
its printed box rules (see the geometry notes next to each block).
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402
from reportlab.pdfbase.pdfmetrics import stringWidth  # noqa: E402

DOC_ID = "home_health_485"
CATEGORY = "home_health_plan_of_care"
BLANK = dg.OFFICIAL_FORMS_DIR / "CMS-485.pdf"
SOURCE_URL = "https://www.cms.gov/Regulations-and-Guidance/Guidance/Manuals/Downloads/R23A_pim.pdf"
FORM_NAME = "Form CMS-485 Home Health Certification and Plan of Care (OMB No. 0938-0357)"

ENTITY = {"patient": "patient", "condition": "condition", "history": "history", "allergy": "allergy",
          "med": "medication", "diet": "diet", "pt": "physical_therapy", "monitor": "monitoring",
          "safety": "safety", "appt": "appointment", "func": "functional_status",
          "advance": "advance_directive", "provider": "provider", "goal": "goal"}

FONT = "ArialNarrow"
INK = (0.05, 0.05, 0.08)

# Box geometry of the blank form (PDF points). Left column x 11.5-293.6, right 293.6-587.5.
X_L, X_MID, X_R = 14.0, 297.0, 585.0


def by_id(items, fid):
    for it in items:
        if it.get("fact_id") == fid:
            return it
    raise KeyError(fid)


def us(iso: str) -> str:
    return dg.fmt_date(iso, "us")


def us_dates(text: str) -> str:
    return re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda m: f"{m[2]}/{m[3]}/{m[1]}", text)


class Overlay:
    """Collects canvas drawing callables for one page and checks that text fits its box."""

    def __init__(self):
        self.items: list = []

    def text(self, x, y, s, size=7.4, font=FONT, align="left", max_width=None):
        fname = dg.font(font)
        if max_width:
            while size > 5.0 and stringWidth(s, fname, size) > max_width:
                size -= 0.1

        def draw(c, w, h, x=x, y=y, s=s, size=size, fname=fname, align=align):
            c.saveState()
            c.setFillColorRGB(*INK)
            c.setFont(fname, size)
            if align == "right":
                c.drawRightString(x, y, s)
            elif align == "center":
                c.drawCentredString(x, y, s)
            else:
                c.drawString(x, y, s)
            c.restoreState()
        self.items.append(draw)

    def flow(self, paragraphs, *, x_first, x_left, x_right, y_first, y_min, size=7.2, leading=8.0,
             font=FONT, para_gap=0.0):
        """Wrap paragraphs inside a box: the first line starts at x_first (after a printed label),
        later lines at x_left. Raises if the text would run below y_min."""
        fname = dg.font(font)
        y = y_first
        first = True
        for para in paragraphs:
            words = para.split(" ")
            line = ""
            x0 = x_first if first else x_left
            while words:
                trial = (line + " " + words[0]).strip()
                if stringWidth(trial, fname, size) <= x_right - x0 or not line:
                    line = trial
                    words.pop(0)
                    continue
                self.text(x0, y, line, size=size, font=font)
                y -= leading
                first = False
                x0 = x_left
                line = ""
            if line:
                self.text(x0, y, line, size=size, font=font)
                y -= leading + para_gap
                first = False
        if y + leading < y_min - 0.01:
            raise SystemExit(f"text overflows its box (last baseline {y + leading:.1f} < {y_min})")
        return y

    def check(self, x, y, size=8.8):
        """Bold X centred in a printed checkbox whose lower-left corner is (x, y)."""
        def draw(c, w, h, x=x, y=y, size=size):
            c.saveState()
            c.setStrokeColorRGB(*INK)
            c.setLineWidth(1.1)
            i = 1.6
            c.line(x + i, y + i, x + size - i, y + size - i)
            c.line(x + i, y + size - i, x + size - i, y + i)
            t = c.beginText()
            t.setTextRenderMode(3)
            t.setFont("Helvetica", 6)
            t.setTextOrigin(x + 1, y + 2.5)
            t.textOut("X")
            c.drawText(t)
            c.restoreState()
        self.items.append(draw)

    def signature(self, x, y, text, h=18) -> float:
        """Handwritten signature IMAGE (not extractable); returns its right edge."""
        img = dg.handwriting_image(text, font="Script", px=72, color=(20, 35, 120), rotation=-2)
        w = h * img.width / img.height
        self.items.append({"x": x, "y": y, "w": w, "h": h, "image": img})
        return x + w


def main() -> int:
    c = dg.load_canonical()
    plan = next(d for d in c["documents"] if d["doc_id"] == DOC_ID)
    date = plan["document_date"]
    pt_ = c["patient"]
    provs = c["providers"]
    meds = c["medications"]
    conds = c["conditions"]
    hist = c["medical_history"]
    allergies = c["allergies"]
    diets = c["dietary_restrictions"]
    safety = c["safety_precautions"]
    mon = c["monitoring"]
    pt_plan = c["pt_plan"]
    fs = c["functional_status"]
    goals = c["care_goals"]

    ortho = by_id(provs, "provider.ortho_feldhaus")
    hha = by_id(provs, "provider.home_health_thistlewood")
    rn = by_id(provs, "provider.rn_carvalho")
    ep = by_id(hist, "history.home_health_episode")
    tka = by_id(hist, "history.right_tka")
    soc = ep["start_of_care"]
    cert_from, cert_to = [s.strip() for s in ep["certification_period"].split(" to ")]

    facts: list[dict] = []

    def F(fid: str, quote: str, **fields) -> str:
        facts.append(dg.fact(fid, ENTITY[fid.split(".")[0]], quote, page=1, fields=fields))
        return quote

    o = Overlay()

    # ---- row 1: boxes 1-5 (y 723.5-748.6; labels at 738) -------------------------------
    medicare = pt_["payer"]["medicare_number"]
    o.text(X_L, 727, medicare, size=7.6, max_width=121)
    o.text(140.5, 727, us(soc), size=7.6)
    o.text(256.5, 725.6, us(cert_from), size=7.6)
    o.text(326, 725.6, us(cert_to), size=7.6)
    o.text(411.5, 727, pt_["other_identifiers"]["home_health_record_no"], size=7.6)
    o.text(512.5, 727, hha["provider_number"], size=7.6, max_width=73)
    F("patient.payer", medicare, primary=pt_["payer"]["primary"], medicare_number=medicare,
      home_health_coverage=pt_["payer"]["home_health_coverage"])

    # ---- boxes 6 and 7 (y 663.3-723.5) ----------------------------------------------------
    addr = pt_["address"]
    name_line = f"{pt_['last_name'].upper()}, {pt_['first_name'].upper()} {pt_['middle_initial']}."
    for i, s in enumerate([name_line, addr["single_line"], f"Tel {pt_['phone']['home']}"]):
        o.text(X_L, 703 - i * 9.5, s, size=8)
    hha_street, hha_city = hha["address"].split(", Suite 5, ")
    for i, s in enumerate([hha["name"], f"{hha_street}, Suite 5", hha_city,
                           f"Tel {hha['phone']}   Fax {hha['fax']}"]):
        o.text(X_MID, 703 - i * 9.5, s, size=8)
    F("patient.identity", name_line, full_name=pt_["full_name"], dob=pt_["dob"], sex=pt_["sex"],
      home_health_record_no=pt_["other_identifiers"]["home_health_record_no"])
    F("patient.address", addr["single_line"], street=addr["street"], city=addr["city"], state=addr["state"],
      zip=addr["zip"])
    F("provider.home_health_thistlewood", hha["name"], name=hha["name"], address=hha["address"],
      phone=hha["phone"], fax=hha["fax"], provider_number=hha["provider_number"])

    # ---- boxes 8 and 9 (y 651.5-663.3) ---------------------------------------------------
    o.text(72, 654, pt_["dob_display"], size=8)
    o.check(263.1, 653.1)  # 9. Sex: F

    # ---- box 10 medications (x 293.6-587.5, y 543.5-651.5; label baseline 653.5) ---------
    abbrev = {
        "med.metformin": "Metformin 500 mg tab: 500 mg (1 tab) PO twice daily with breakfast and supper",
        "med.glipizide": "Glipizide 5 mg tab: 2.5 mg (1/2 tab) PO once daily 30 min before breakfast",
        "med.lisinopril": "Lisinopril 10 mg tab: 10 mg (1 tab) PO once daily in the morning",
        "med.simvastatin": "Simvastatin 20 mg tab: 20 mg (1 tab) PO once daily in the evening",
        "med.aspirin": "Aspirin 81 mg DR tab: 81 mg (1 tab) PO twice daily with breakfast and supper; "
                       "last dose PM 12/15/2026",
        "med.acetaminophen": "Acetaminophen 500 mg tab: 1,000 mg (2 tabs) PO three times daily (8 AM, 2 PM, "
                             "8 PM); max 3,000 mg/24 h",
        "med.oxycodone": "Oxycodone IR 5 mg tab: 5 mg (1 tab) PO every 6 h PRN severe pain; max 3 tabs/24 h",
        "med.senna_docusate": "Sennosides 8.6 mg/docusate 50 mg tab: 2 tabs PO at bedtime; hold for loose stools",
        "med.vitamin_d3": "Vitamin D3 25 mcg (1,000 units) tab: 1,000 units (1 tab) PO once daily with breakfast",
        "med.epinephrine": "Epinephrine 0.3 mg auto-injector: 0.3 mg IM outer thigh PRN anaphylaxis, call 911; "
                           "may repeat x1 in 5 min",
    }
    order = ["med.metformin", "med.glipizide", "med.lisinopril", "med.simvastatin", "med.vitamin_d3",
             "med.aspirin", "med.acetaminophen", "med.oxycodone", "med.senna_docusate", "med.epinephrine"]
    lines = []
    for fid in order:
        m = by_id(meds, fid)
        # every abbreviated line must carry the canonical strength and dose numbers
        line = abbrev[fid] + (" (N)" if m["status_at_discharge"] == "new" else "")
        lines.append((fid, m, line))
    fname = dg.font(FONT)
    size = 7.0
    while max(stringWidth(s, fname, size) for _, _, s in lines) > X_R - X_MID and size > 5.6:
        size -= 0.1
    y = 644.0
    for fid, m, line in lines:
        o.text(X_MID, y, line, size=size)
        quote = line
        fields = {"name": m["name"], "dose": m["dose"], "route": m["route"], "frequency": m["frequency"],
                  "new_this_episode": m["status_at_discharge"] == "new"}
        if m.get("end_date"):
            fields["end_date"] = m["end_date"]
        if m.get("prn"):
            fields["prn"] = True
            fields["prn_indication"] = m["prn_indication"]
        if m.get("max_daily_dose"):
            fields["max_daily_dose"] = m["max_daily_dose"]
        F(fid, quote, **fields)
        y -= 9.4
    if y + 9.4 < 546:
        raise SystemExit("medication list overflows box 10")

    # ---- boxes 11-13 diagnoses (code x 14, description x 68, date x 237) --------------------
    tka_after = by_id(conds, "condition.tka_aftercare")
    anemia = by_id(conds, "condition.postop_anemia")
    dm = by_id(conds, "condition.t2dm")
    htn = by_id(conds, "condition.htn")
    oa = by_id(conds, "condition.oa")

    def dx(y, code, desc, when, size=7.2):
        o.text(X_L, y, code, size=size, max_width=50)
        o.text(68.5, y, desc, size=size, max_width=164)
        o.text(237, y, when, size=size, max_width=54)

    dx(630.5, tka_after["icd10"][0], tka_after["name"], us(tka["date"]))            # 11 principal
    dx(606.0, "", tka["procedure"], us(tka["date"]))                                   # 12 surgical procedure
    other = [
        (tka_after["icd10"][1], "Presence of right artificial knee joint", us(tka["date"])),
        (anemia["icd10"], anemia["name"], us(anemia["onset"])),
        (dm["icd10"], dm["name"], dm["onset"]),
        (htn["icd10"], htn["name"], htn["onset"]),
        (oa["icd10"][0], oa["name"], oa["onset"]),
        (f"{oa['icd10'][1]}, {oa['icd10'][2]}", "(hands, right and left)", oa["onset"]),
    ]
    yy = 584.5
    for code, desc, when in other:
        dx(yy, code, desc, when, size=6.9)
        yy -= 7.55
    F("condition.tka_aftercare", f"{tka_after['icd10'][0]} {tka_after['name']}", name=tka_after["name"],
      icd10=tka_after["icd10"], date=tka["date"])
    F("history.right_tka", tka["procedure"], procedure=tka["procedure"], date=tka["date"])
    F("condition.postop_anemia", f"{anemia['icd10']} {anemia['name']}", name=anemia["name"], icd10=anemia["icd10"],
      onset=anemia["onset"])
    F("condition.t2dm", f"{dm['icd10']} {dm['name']}", name=dm["name"], icd10=dm["icd10"], onset=dm["onset"])
    F("condition.htn", f"{htn['icd10']} {htn['name']}", name=htn["name"], icd10=htn["icd10"], onset=htn["onset"])
    F("condition.oa", f"{oa['icd10'][0]} {oa['name']}", name=oa["name"], icd10=oa["icd10"], onset=oa["onset"])

    # ---- box 14 DME (x 11.5-293.6, y 519.3-543.5; label ends x 91) and box 15 safety --------
    dme_items = ["Front-wheeled rolling walker", "shower chair with back", "handheld shower head",
                 "grab bars", "raised toilet seat with arms", "reacher", "sock aid", "long-handled sponge",
                 "long-handled shoehorn", "cold packs", "glucose meter and supplies", "BP cuff"]
    canon_dme = [d.lower() for d in fs["dme"]["items"]]
    o.flow(["; ".join(dme_items)], x_first=95, x_left=X_L, x_right=291, y_first=534.2, y_min=521,
           size=6.5, leading=6.3)
    F("func.dme", "Front-wheeled rolling walker; shower chair with back; handheld shower head",
      items=[d for d in fs["dme"]["items"] if d.lower() not in ("medical alert pendant", "bedside wireless chime",
                                                               "locked medication box",
                                                               "weekly am/pm pill organizer")])
    assert all(any(k.split(" and ")[0].lower() in cd for cd in canon_dme) for k in dme_items if k != "BP cuff")

    fall = by_id(safety, "safety.fall_risk")
    safety_text = ("Fall precautions: walker within reach at all times; clear walkways; non-skid shoes; "
                   "night lights. Knee precautions. Bleeding precautions (aspirin). Hypoglycemia precautions. "
                   "Epinephrine auto-injector at home (food anaphylaxis). Emergency plan: 911.")
    o.flow([safety_text], x_first=379, x_left=X_MID, x_right=X_R, y_first=534.2, y_min=521,
           size=6.5, leading=6.3)
    F("safety.fall_risk", "Fall precautions: walker within reach at all times; clear walkways; non-skid shoes;",
      measures=["Walker within reach at all times", "Clear walkways", "Non-skid shoes", "Night lights"])

    # ---- box 16 nutrition and box 17 allergies (y 507.1-519.3) ----------------------------
    o.text(84, 509.6, "Consistent-carb (diabetic); 2,000 mg sodium; peanut-free; shellfish-free", size=6.9,
           max_width=207)
    al = {a["fact_id"]: a for a in allergies}
    o.text(349, 509.6, "Peanuts (anaphylaxis); Shellfish (hives, vomiting); Penicillin (hives)", size=6.9,
           max_width=236)
    F("allergy.peanut", "Peanuts (anaphylaxis)", allergen="Peanuts", reaction="Anaphylaxis",
      severity=al["allergy.peanut"]["severity"])
    F("allergy.shellfish", "Shellfish (hives, vomiting)", allergen="Shellfish", reaction="Hives and vomiting",
      severity=al["allergy.shellfish"]["severity"])
    F("allergy.penicillin", "Penicillin (hives)", allergen="Penicillin", reaction="Hives",
      severity=al["allergy.penicillin"]["severity"])

    # ---- 18.A functional limitations / 18.B activities permitted ---------------------------
    o.check(147.9, 460.3)   # 18A 7 Ambulation
    o.check(219.1, 460.0)   # 18A B Other (Specify)
    o.text(147.9, 438.6, "B - Other: stairs; right knee range of motion", size=6.8)
    o.check(313.4, 460.3)   # 18B 3 Up As Tolerated
    o.check(313.4, 436.8)   # 18B 5 Exercises Prescribed
    o.check(514.6, 472.3)   # 18B B Walker
    o.check(514.6, 448.6)   # 18B D Other (Specify)
    o.text(413.6, 438.6, "D - Other: WBAT right leg; no kneeling", size=6.8)

    # ---- 19 mental status / 20 prognosis -------------------------------------------------
    o.check(147.9, 424.7)   # 1 Oriented
    o.text(X_R, 426.4, "Cognitively intact; Mini-Cog 5 of 5", size=6.8, align="right")
    o.check(413.6, 401.1)   # 4 Good
    F("func.cognition", "Cognitively intact; Mini-Cog 5 of 5", status="Oriented, cognitively intact",
      mini_cog="5 of 5", date="2026-11-13")

    # ---- 21 orders (x 11.5-587.5, y 213.1-399.8; label baseline 390) ----------------------
    bg = by_id(mon, "monitor.blood_glucose")
    bp = by_id(mon, "monitor.blood_pressure")
    pain = by_id(mon, "monitor.pain")
    wb = pt_plan["weight_bearing"]
    prec = pt_plan["precautions"]
    cc = by_id(diets, "diet.consistent_carb")
    na = by_id(diets, "diet.sodium_2000")
    bleed = by_id(safety, "safety.bleeding_aspirin")
    hypo = by_id(safety, "safety.hypoglycemia")
    mob = fs["mobility"]

    sn = ("SN 1W9: skilled nursing visit once a week for 9 weeks for vital signs, incision check, medication "
          "review and teaching, weekly pill-organizer fill (SN prepares glipizide half tablets), oxycodone count "
          "and review of the glucose and blood pressure log.")
    pt_order = (f"PT: evaluation {us(pt_plan['evaluation_date'])}, then PT 3W5 (Monday, Wednesday, Friday through "
                f"{us(pt_plan['last_visit'])}) for therapeutic exercise and home exercise program, gait training with "
                "rolling walker, stair training (3 front steps with handrail) and right knee range of motion.")
    wb_line = "Weight bearing as tolerated (WBAT), right leg; use the rolling walker for all walking until the " \
              "physical therapist clears a cane."
    prec_line = prec["summary_line"]
    mob_line = "Mobility: ambulates with a front-wheeled rolling walker, weight bearing as tolerated on the right leg."
    bg_line = (f"Monitoring: fingerstick blood glucose twice daily at {bg['times'][0]} (before breakfast) and "
               f"{bg['times'][1]} (before supper), target {bg['target']}; home blood pressure once daily at "
               f"{bp['times'][0]}, seated, left arm, before morning medicines; pain score 0-10 each visit, goal 3 or "
               "less at rest and 5 or less with exercise; incision check each visit.")
    notify = ("SN to notify physician: blood glucose above 300 mg/dL once or above 250 mg/dL on two checks in a row; "
              "glucose below 70 mg/dL treated with the 15-15 rule and reported to SN the same day (911 if below 54 "
              "with confusion); systolic BP 160 or higher or below 100, or diastolic 100 or higher; temperature "
              "101.0 F or higher or any incision redness, warmth, swelling, drainage or opening; pain 7/10 or higher "
              "not relieved 1 hour after oxycodone; new calf pain or swelling; any bleeding.")
    teach = ("SN to teach: hypoglycemia signs and the 15-15 rule (glipizide); bleeding precautions on aspirin 81 mg "
             "twice daily through 12/15/2026 - no NSAIDs; opioid safety (oxycodone at least 6 hours apart, no more "
             "than 3 in 24 hours, locked box); epinephrine auto-injector use for anaphylaxis, then call 911.")
    sf = by_id(diets, "diet.shellfish_free")
    sf_items = sf["summary_line"].split(": ", 1)[1].rstrip(".")   # "no shrimp, crab, ... or scallops"
    diet_line = (f"Diet: {cc['name'].lower()} (diabetic); sodium no more than {na['limit_mg_per_day']:,} mg per "
                 f"day; strictly peanut-free (including peanut oil); strictly shellfish-free ({sf_items}).")
    homebound = f"Homebound status: {ep['homebound_status']}."
    o.flow([sn, pt_order, wb_line, prec_line, mob_line, bg_line, notify, teach, diet_line, homebound],
           x_first=X_L, x_left=X_L, x_right=X_R, y_first=380.5, y_min=216, size=7.3, leading=8.25, para_gap=1.6)

    F("history.home_health_episode", ep["homebound_status"], start_of_care=soc,
      certification_period=ep["certification_period"], orders=ep["orders"],
      homebound_status=ep["homebound_status"], rehab_potential=ep["rehab_potential"],
      certifying_physician=ortho["name"])
    F("pt.plan", f"PT 3W5 (Monday, Wednesday, Friday through {us(pt_plan['last_visit'])})",
      frequency_code=pt_plan["frequency_code"], evaluation_date=pt_plan["evaluation_date"],
      visit_days=pt_plan["visit_days"], last_visit=pt_plan["last_visit"])
    F("pt.weight_bearing", "Weight bearing as tolerated (WBAT), right leg", status=wb["status"],
      device="Rolling walker until PT clears a cane")
    F("pt.precautions", prec_line, items=prec["items"][:5])
    F("func.mobility", mob_line, device=mob["device"], weight_bearing="As tolerated, right leg")
    F("monitor.blood_glucose", f"fingerstick blood glucose twice daily at {bg['times'][0]} (before breakfast) and "
      f"{bg['times'][1]} (before supper), target {bg['target']}", frequency=bg["frequency"], times=bg["times"],
      target=bg["target"], notify_physician="above 300 mg/dL once or above 250 mg/dL on two checks in a row",
      low_glucose="below 70 mg/dL: 15-15 rule and report to SN the same day; 911 if below 54 with confusion")
    F("monitor.blood_pressure", f"home blood pressure once daily at {bp['times'][0]}, seated, left arm, before "
      "morning medicines", frequency=bp["frequency"], times=bp["times"],
      notify="systolic 160 or higher or below 100, or diastolic 100 or higher")
    F("monitor.pain", "pain score 0-10 each visit, goal 3 or less at rest and 5 or less with exercise",
      scale="0-10", target=pain["target"], notify="7/10 or higher not relieved 1 hour after oxycodone")
    F("monitor.incision", "temperature 101.0 F or higher or any incision redness, warmth, swelling, drainage or "
      "opening", frequency="Each visit", fever_threshold="101.0 F")
    F("safety.hypoglycemia", "hypoglycemia signs and the 15-15 rule (glipizide)", related_med="Glipizide")
    F("safety.bleeding_aspirin", "bleeding precautions on aspirin 81 mg twice daily through 12/15/2026 - no NSAIDs",
      aspirin_through="2026-12-15", avoid="NSAIDs")
    F("diet.consistent_carb", f"Diet: {cc['name'].lower()} (diabetic)", name=cc["name"])
    F("diet.sodium_2000", f"sodium no more than {na['limit_mg_per_day']:,} mg per day",
      limit_mg_per_day=na["limit_mg_per_day"])
    F("diet.peanut_free", "strictly peanut-free (including peanut oil)", name="Peanut-free diet")
    F("diet.shellfish_free", f"strictly shellfish-free ({sf_items})", name=sf["name"],
      excludes=["shrimp", "crab", "lobster", "crawfish", "clams", "mussels", "oysters", "scallops"])

    # ---- 22 goals / rehab potential / discharge plans (y 153.6-213.1; label baseline 202.8) ---
    gid = ["goal.knee_rom", "goal.ambulation", "goal.stairs", "goal.no_falls", "goal.incision"]
    gtext = []
    for k, g in enumerate(gid, start=1):
        gg = by_id(goals, g)
        gtext.append(f"({k}) {gg['goal']} by {us(gg['target_date'])}.")
        F(g, f"{gg['goal']} by {us(gg['target_date'])}", goal=gg["goal"], target_date=gg["target_date"])
    dc_plan = us_dates(ep["discharge_plan"])
    o.flow(["Goals: " + " ".join(gtext),
            f"Rehab potential: {ep['rehab_potential']}. Discharge plan: {dc_plan}."],
           x_first=X_L, x_left=X_L, x_right=X_R, y_first=193.8, y_min=156, size=7.3, leading=8.25, para_gap=1.0)

    # ---- 23 nurse signature / 25 date received / 24 physician / 27 signature -------------
    # box 23: the printed label runs to x ~248 on the top line; sign after it, date at the right
    o.text(X_L, 132.6, f"{rn['name']}, case manager", size=7.6)
    sig_end = o.signature(252, 130.8, "D. Carvalho", h=16)
    o.text(max(sig_end + 6, 358), 132.6, us(date), size=7.6)
    if max(sig_end + 6, 358) + 38 > 406:
        raise SystemExit("box 23 signature/date do not fit")
    o.text(411, 132.6, us(date), size=7.6)
    for i, s in enumerate([ortho["name"], ortho["organization"], ortho["address"],
                           f"Tel {ortho['phone']}   Fax {ortho['fax']}"]):
        o.text(X_L, 108.5 - i * 9.2, s, size=7.8)
    o.signature(28, 33.5, "Marcus T. Feldhaus", h=21)
    o.text(214, 37.5, us(date), size=8)
    F("provider.ortho_feldhaus", ortho["name"], name=ortho["name"], organization=ortho["organization"],
      address=ortho["address"], phone=ortho["phone"], role="Certifying physician")
    F("provider.rn_carvalho", f"{rn['name']}, case manager", name=rn["name"], organization=rn["organization"],
      role="Home health nurse case manager")

    path = dg.packet_path(plan["filename"])
    author = plan["author_person"]
    # The cms.gov file carries one widget, a manual-exhibit stamp ("Exhibit 31") that is not part
    # of the form itself; flatten_widgets=False drops it instead of painting it into the page.
    pages = dg.overlay_on_official_form(BLANK, {1: o.items}, path, title=plan["title"], author=author,
                                        document_date=date, flatten_widgets=False)
    print(f"built {path.name}: {pages} pages")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=date, author=author,
                facts=facts, official_form={"name": FORM_NAME, "source_url": SOURCE_URL})
    out = dg.SCRATCH_DIR / "w1_previews"
    dg.preview_png(path, out / f"{DOC_ID}_p1.png", page=1, dpi=110)
    dg.render_page_image(path, 1, dpi=220).save(out / f"{DOC_ID}_p1_hi.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
