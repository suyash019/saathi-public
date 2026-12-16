"""home_safety_assessment: private-duty agency home safety walkthrough (typed PDF).

SYNTHETIC demonstration record for a fictional patient. Every patient fact comes from the
canonical profile (tools/docgen/canonical/maya.json).

Layout follows the home safety / environmental assessment forms agencies use at the
initial in-home visit: client and home information, fall-risk screen (Morse Fall Scale,
re-laid out in our own design with a citation line), mobility and sensory items that bear
on safety, a room-by-room checklist (Yes / No / N/A with findings, item wording modelled on
CDC STEADI "Check for Safety" and the Merck Manual home hazard table), durable medical
equipment present, emergency readiness, open recommendations and signatures.

Checklist answers are only given where the canonical profile states the finding; nothing
about the home is added. The document is dated 2026-11-17, before a live-in caregiver was
named (Jordan Alvarez was assigned on 2026-11-20), so no caregiver is named here.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402
from reportlab.platypus import Flowable  # noqa: E402

DOC_ID = "home_safety_assessment"
CATEGORY = "safety_assessment"
GREEN = "#2F5D50"

_ISO_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")


def us(text: str) -> str:
    """Rewrite ISO dates inside canonical text as US dates (11/13/2026)."""
    return _ISO_RE.sub(lambda m: f"{m.group(2)}/{m.group(3)}/{m.group(1)}", str(text))


def t12(hhmm: str) -> str:
    h, m = (int(x) for x in hhmm.split(":"))
    return f"{h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"


def times12(text: str) -> str:
    return re.sub(r"\b([01]\d|2[0-3]):([0-5]\d)\b", lambda m: t12(m.group(0)), text)


def lc(s: str) -> str:
    return s[0].lower() + s[1:] if s else s


def index(canonical: dict) -> dict[str, dict]:
    """Map every fact_id in the canonical JSON to the object that carries it."""
    out: dict[str, dict] = {}

    def walk(node):
        if isinstance(node, dict):
            fid = node.get("fact_id")
            if isinstance(fid, str):
                out[fid] = node
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(canonical)
    return out


def check_fit(label: str, texts, width: float, size: float, font: str = "Helvetica", pad: float = 9.0) -> None:
    """Fail loudly if a table cell that must stay on one line (it is quoted) would wrap."""
    for t in texts:
        w = pdfmetrics.stringWidth(t, font, size)
        if w > width - pad:
            raise SystemExit(f"layout: {label} cell {t!r} needs {w:.0f}pt > {width - pad:.0f}pt")


class CheckCell(Flowable):
    """A single checkbox for a Yes / No / N/A table column (vector box + invisible [X]/[ ])."""

    def __init__(self, checked: bool, size: float = 7.6):
        super().__init__()
        self.checked = checked
        self.size = size
        self.width = size
        self.height = size * 1.22

    def wrap(self, availWidth, availHeight):  # noqa: N803
        return self.width, self.height

    def draw(self):
        dg.draw_checkbox(self.canv, 0, self.height - self.size * 0.82, self.checked, size=self.size,
                         font_size=self.size)


def ynn(answer: str) -> list:
    """answer 'Y', 'N' or 'NA' -> three checkbox cells."""
    return [CheckCell(answer == "Y"), CheckCell(answer == "N"), CheckCell(answer == "NA")]


def main() -> int:
    canon = dg.load_canonical()
    ix = index(canon)
    plan = next(d for d in canon["documents"] if d["doc_id"] == DOC_ID)
    doc_date = plan["document_date"]                       # 2026-11-17 in-home assessment
    assert doc_date == canon["meta"]["key_dates"]["agency_in_home_assessment"]
    path = dg.packet_path(plan["filename"])
    author = plan["author_person"]

    patient = canon["patient"]
    addr = patient["address"]
    living = patient["living_situation"]
    agency = canon["agency"]
    rn = ix["provider.care_manager_bellamy"]
    leah = ix["contact.leah_park"]
    ruth = ix["contact.ruth_okafor"]
    alert = ix["contact.medical_alert"]
    fs = canon["functional_status"]
    morse = fs["morse"]
    pt = canon["pt_plan"]
    S = {s["fact_id"]: s for s in canon["safety_precautions"]}
    interim = agency["interim_service"]
    terms = agency["service_terms"]
    assert fs["assessed_date"] == doc_date and morse["date"] == doc_date
    assert rn["name"] == author

    # ----- letterhead (same look as the agency's other intake forms) --------------------
    street, rest = agency["address"].split(", ", 1)
    suite, city = rest.split(", ", 1)
    lic = agency["license"].replace("Home care agency license ", "License ")
    lh = dg.Letterhead(
        org=agency["name"], department="Client Services - RN Care Management",
        tagline=f"Private-duty home care  |  {lic}",
        address_lines=[f"{street}, {suite}", city],
        phone=agency["phone"], fax=agency["fax"], email=agency["email"],
        logo="leaf", color=GREEN, accent="#8DB580")
    client_id = patient["other_identifiers"]["agency_client_id"]
    running = (f"ELLISON, MAYA R.  |  Client ID {client_id}  |  DOB {patient['dob_display']}  |  "
               f"Assessed {dg.fmt_date(doc_date)}")
    assert (pdfmetrics.stringWidth(running, "Helvetica-Bold", 8) + 12
            + pdfmetrics.stringWidth(agency["name"], "Helvetica", 7.5)) < 612 - 108
    doc = dg.DocBuilder(path, title=plan["title"], author=f"{author}, {agency['name']}",
                        subject="Home safety and fall-risk assessment (synthetic)",
                        document_date=doc_date, letterhead=lh, running_header=running,
                        footer_left="JLHC Form HS-300  Home Safety Assessment (Rev. 03/2026)", font_size=9.2)
    W = doc.width
    facts: list[dict] = []

    def F(fid, entity, quote, **fields):
        facts.append(dg.fact(fid, entity, " ".join(quote.split()), fields=fields))

    def section(text: str, min_space: float = 120) -> None:
        doc.cond_page_break(min_space)
        doc.heading(text, 1)

    def summary(label: str, text: str) -> str:
        """Bold run-in label + canonical summary line (ISO dates shown as US dates); returns the
        text as printed so it can be quoted."""
        shown = us(text)
        doc.paragraph(f"<b>{dg.esc(label)}</b> {dg.esc(shown)}", "body", spaceAfter=3)
        return shown

    chk_cols = [0.355, 0.045, 0.045, 0.05, 0.505]

    def checklist(rows: list[tuple[str, str, str]]) -> None:
        data = [[item, *ynn(ans), note] for item, ans, note in rows]
        doc.table(data, header=["Item checked", "Yes", "No", "N/A", "Findings / action"],
                  col_widths=chk_cols, font_size=8.1, align=["left", "center", "center", "center", "left"],
                  extra_style=[("ALIGN", (1, 1), (3, -1), "CENTER"), ("VALIGN", (1, 1), (3, -1), "TOP")])
        doc.spacer(2)

    # ======================================================================================
    # Title and client information
    # ======================================================================================
    doc.title_block("HOME SAFETY ASSESSMENT",
                    subtitle="Environmental walkthrough and fall-risk screen - initial in-home visit",
                    meta=[("Assessment date", dg.fmt_date(doc_date)), ("Visit type", "Initial, in home"),
                          ("Client ID", client_id), ("Assessor", rn["name"])])
    id_line = (f"Client: {patient['full_name']}  |  DOB: {patient['dob_display']}  |  Age: {patient['age']}  |  "
               f"Client ID: {client_id}")
    doc.paragraph(id_line, "bold", fontSize=9.6)
    F("patient.identity", "patient", id_line, full_name=patient["full_name"], dob=patient["dob"],
      age=patient["age"], agency_client_id=client_id)

    section("A. CLIENT AND HOME", 150)
    doc.label_values([
        ("Address", addr["single_line"]),
        ("Directions for EMS", addr["cross_street_for_ems"]),
        ("Type of home", addr["home_type"]),
        ("Home phone", patient["phone"]["home"]),
        ("Pets in home", living["pets"]),
        ("Present at visit", f"{patient['full_name']} (client); {leah['name']} (daughter)"),
    ], columns=1, font_size=8.8, label_width=100)
    F("patient.address", "patient", addr["single_line"], street=addr["street"], city=addr["city"],
      state=addr["state"], zip=addr["zip"], home_type=addr["home_type"],
      cross_street_for_ems=addr["cross_street_for_ems"])
    doc.spacer(3)

    ls_first = living["summary"].split(". Daughter")[0] + "."
    assert ls_first.startswith("Lives independently") and "fully independent" in ls_first
    leah_from, leah_to = canon["meta"]["key_dates"]["hospital_discharge"], canon["meta"]["key_dates"]["daughter_departs"]
    live_in = terms["live_in_start"]
    doc.paragraph(
        f"<b>Living situation.</b> {dg.esc(ls_first)} Her daughter, {dg.esc(leah['name'])}, has stayed with her "
        f"since discharge on {dg.fmt_date(leah_from)} and returns home on {dg.fmt_date(leah_to)}. Juniper Lane "
        f"interim hourly visits start {dg.fmt_date(interim['start'])}; a live-in caregiver (to be assigned) starts "
        f"Monday {dg.fmt_date(live_in)} at {t12(canon['caregiver']['start_time'])}. "
        f"{dg.esc(living['sleeping_arrangement'])}.")
    F("patient.living_situation", "patient", ls_first,
      lived_alone_before_surgery=living["lived_alone_before_surgery"], pets=living["pets"],
      daughter_staying=f"{leah_from} to {leah_to}", live_in_caregiver_start=live_in,
      sleeping_arrangement=living["sleeping_arrangement"])
    surgery = canon["meta"]["key_dates"]["surgery_right_tka"]
    doc.paragraph(
        f"<b>Reason for assessment.</b> Home safety walkthrough before private-duty services begin, after a right "
        f"total knee arthroplasty on {dg.fmt_date(surgery)} and hospital discharge on {dg.fmt_date(leah_from)}. "
        "Each room Maya uses was walked with her and her daughter; she demonstrated walking with her walker "
        "between the bedroom, bathroom, kitchen and living room.")

    # ======================================================================================
    # B. Fall risk
    # ======================================================================================
    section("B. FALL RISK SCREEN - MORSE FALL SCALE", 230)
    falls = ix["history.falls"]
    doc.paragraph(f"Falls history: {us(falls['summary'])}.", "body", spaceAfter=3)
    item_w, find_w, pts_w = W * 0.33, W * 0.57, W * 0.10
    mrows, mtexts = [], []
    for it in morse["items"]:
        finding = f"{it['level']} - {lc(it['description'])}"
        mrows.append([it["item"], finding, str(it["score"])])
        mtexts.append((it["item"], finding))
    check_fit("Morse item", [a for a, _ in mtexts], item_w, 8.3)
    check_fit("Morse finding", [b for _, b in mtexts], find_w, 8.3)
    total_row = ["Total score", f"{morse['risk_level']}", str(morse["total"])]
    doc.table(mrows + [total_row], header=["Item", "Finding", "Points"], col_widths=[item_w, find_w, pts_w],
              font_size=8.3, align=["left", "left", "right"],
              extra_style=[("FONTNAME", (0, len(mrows) + 1), (-1, -1), "Helvetica-Bold"),
                           ("BACKGROUND", (0, len(mrows) + 1), (-1, -1), colors.HexColor("#E4EDE6")),
                           ("LINEABOVE", (0, len(mrows) + 1), (-1, -1), 0.9, colors.HexColor(GREEN))])
    assert sum(it["score"] for it in morse["items"]) == morse["total"]
    for it, row in zip(morse["items"], mrows):
        F(it["fact_id"], "fall_risk_item", " ".join(row), instrument="Morse Fall Scale", item=it["item"],
          response=it["level"], detail=it["description"], score=it["score"])
    doc.paragraph("Scoring: history of falling no 0 / yes 25; secondary diagnosis no 0 / yes 15; ambulatory aid "
                  "none, bed rest or nurse assist 0 / crutches, cane or walker 15 / furniture 30; IV or saline lock "
                  "no 0 / yes 20; gait normal, bed rest or wheelchair 0 / weak 10 / impaired 20; mental status "
                  "oriented to own ability 0 / overestimates or forgets limitations 15. Risk levels: "
                  f"{morse['risk_cutoffs']}.", "tiny")
    doc.paragraph(f"Instrument: {morse['instrument']}. {morse['citation']}. Re-laid out by the agency; "
                  "not the publisher's form.", "tiny")
    fr = S["safety.fall_risk"]
    doc.note(f"<b>{dg.esc(morse['summary_line'])}</b> {dg.esc(fr['summary_line'])}",
             title="Fall risk result", tone="warning")
    F("func.morse_total", "fall_risk_score", morse["summary_line"], instrument=morse["instrument"],
      total=morse["total"], risk_level=morse["risk_level"], risk_cutoffs=morse["risk_cutoffs"])
    F("safety.fall_risk", "safety_precaution", fr["summary_line"], risk_level="High", morse_total=morse["total"],
      measures=fr["measures"])

    # ======================================================================================
    # C. Mobility and senses
    # ======================================================================================
    section("C. MOBILITY, PRECAUTIONS AND SENSES", 150)
    mob = fs["mobility"]
    vis = fs["vision"]
    rows = [
        ("Mobility", mob["summary_line"]),
        ("Weight bearing", pt["weight_bearing"]["summary_line"]),
        ("Knee precautions", pt["precautions"]["summary_line"]),
        ("Steps", pt["stairs"]["summary_line"]),
        ("Vision", vis["summary_line"]),
        ("Hearing", fs["hearing"]["summary_line"]),
        ("Night-time", fs["continence"]["summary_line"]),
        ("Cognition", us(fs["cognition"]["summary_line"])),
    ]
    doc.table([[a, b] for a, b in rows], col_widths=[0.17, 0.83], font_size=8.4, bold_first_col=True,
              zebra=False, grid="horizontal")
    F("func.mobility", "functional_status", mob["summary_line"], device=mob["device"],
      transfers=mob["transfers"], stairs=mob["stairs"], driving=mob["driving"],
      weight_bearing="as tolerated, right leg", supervision="supervision for walking")
    F("pt.precautions", "physical_therapy_precaution", pt["precautions"]["summary_line"],
      items=pt["precautions"]["items"])
    F("pt.stairs", "physical_therapy_precaution", pt["stairs"]["summary_line"],
      entry="front entry", up_first="left leg", down_first="right leg", caregiver_position="one step below")
    F("func.vision", "functional_status", vis["summary_line"], glasses="progressive",
      cataracts="early, both eyes, not limiting", retinopathy="none on last dilated exam 2025-12-09")

    # ======================================================================================
    # D. Room-by-room walkthrough
    # ======================================================================================
    section("D. ROOM-BY-ROOM WALKTHROUGH", 200)
    doc.paragraph("Yes = meets the safety item; No = hazard found (see recommendations in section G); "
                  "N/A = not applicable during recovery.", "small")

    steps = S["safety.home_steps"]
    winter = S["safety.winter"]
    layout_ = S["safety.home_layout"]
    rugs = S["safety.rugs_cords"]
    light = S["safety.lighting"]
    bath = S["safety.bathroom_equipment"]
    smoke = S["safety.smoke_co"]
    emerg = S["safety.emergency_plan"]
    recs = S["safety.home_recommendations"]
    ana = S["safety.anaphylaxis"]
    hypo = S["safety.hypoglycemia"]
    opioid = S["safety.opioid"]
    snow_service = winter["details"].split("Snow service: ", 1)[1].split(", on Maya")[0]
    porch = steps["details"].split(". ")[0].replace("16:30", t12("16:30"))
    assert "16:30" in steps["details"] and "Ice melt kept by the front door" in steps["details"]

    # 1. Exterior
    with doc.keep_together():
        doc.heading("1. Exterior, entrances and steps", 2)
        q = summary("Entrances:", steps["summary_line"])
        checklist([
            ("Entry steps have a sturdy handrail", "Y", "Front entry: 3 steps, handrail on the right going up."),
            ("Handrails on both sides of entry steps", "N",
             "No rail on the left side going up. Add a second handrail (recommendation 1)."),
            ("Second exit safe to use", "N", "Side door: 2 steps, no rail. Not to be used."),
            ("Entrance lit after dark", "Y", f"{porch}."),
            ("Snow and ice removal arranged", "Y",
             f"Snow service: {snow_service}; ice melt kept by the front door."),
            ("Home easy for EMS to find and enter", "Y",
             f"{addr['cross_street_for_ems']}. Neighbor {ruth['name']} keeps a spare house key."),
        ])
    F("safety.home_steps", "home_safety_finding", q, entrance="front entry", steps=3,
      handrail="right side going up", side_door="2 steps, no rail, not used",
      porch_light="timer from 16:30", ice_melt="kept by the front door")
    q = summary("Winter:", winter["summary_line"])
    F("safety.winter", "home_safety_finding", q, snow_service=snow_service,
      outdoor_walking="none on snow or ice", ice_melt="caregiver spreads ice melt on the steps before any outing")

    # 2. Living areas
    with doc.keep_together():
        doc.heading("2. Living room, hallway and floors", 2)
        q_layout = summary("Layout:", layout_["summary_line"])
        q_rugs = summary("Rugs and cords:", rugs["summary_line"])
        checklist([
            ("Clear walker path, at least 36 inches wide", "Y",
             "Between bedroom, bathroom, kitchen and living room."),
            ("Throw rugs removed or secured", "Y", f"Removed {dg.fmt_date('2026-11-14')}."),
            ("Cords kept out of walkways", "Y", "Lamp and phone cords secured along walls."),
            ("Floors free of clutter", "Y", rugs["details"]),
            ("Firm chair with armrests", "Y",
             "Recliner with firm seat and armrests in the living room; avoid low soft couches."),
            ("Light switches reachable at room entrances", "Y", "Reachable at room entrances."),
            ("Night light in hallway", "Y", "In place."),
        ])
    F("safety.home_layout", "home_safety_finding", q_layout,
      living_floor="first floor", rooms_used=["bedroom", "full bathroom", "kitchen", "living room"],
      walker_path="at least 36 inches wide", bed_height_in=21, recliner="firm seat and armrests",
      laundry="basement (caregiver only)")
    F("safety.rugs_cords", "home_safety_finding", q_rugs, throw_rugs_removed="2026-11-14",
      cords="secured along walls")

    # 3. Kitchen
    epi_loc = ana["measures"][0]
    glucose_loc = hypo["measures"][1]
    with doc.keep_together():
        doc.heading("3. Kitchen", 2)
        checklist([
            ("Everyday items within easy reach", "N",
             "Move everyday kitchen items to counter height (recommendation 3)."),
            ("Night lighting in kitchen", "N", "Add a motion-sensor night light (recommendation 2)."),
            ("Fire extinguisher present", "Y", "Under the kitchen sink."),
            ("Emergency papers posted", "Y",
             "Emergency information sheet, medication list and MOLST on the refrigerator door."),
            ("Allergy emergency kit located", "Y", f"{epi_loc}."),
            ("Low blood sugar supplies on hand", "Y", f"{glucose_loc}."),
        ])

    # 4. Bathroom
    water = bath["details"].split(". ")[1].rstrip(".")
    with doc.keep_together():
        doc.heading("4. Bathroom (first floor)", 2)
        q = summary("Equipment:", bath["summary_line"])
        checklist([
            ("Grab bars at toilet and in shower", "Y", f"Installed {dg.fmt_date('2026-11-06')}."),
            ("Raised toilet seat", "Y", "With arms."),
            ("Shower seat and handheld shower", "Y", "Shower chair with back; handheld shower."),
            ("Non-slip surface in shower", "Y", "Non-slip mat."),
            ("Hot water 120 F or lower", "Y", f"{water}."),
            ("Night light in bathroom", "Y", "In place."),
            ("Alert device usable in shower", "Y", "Pendant is waterproof and stays on in the shower."),
            ("Tub bathing", "NA", "No tub baths, hot tubs or swimming until the surgeon clears the incision."),
        ])
    F("safety.bathroom_equipment", "home_safety_finding", q,
      grab_bars="shower and beside the toilet, installed 2026-11-06", raised_toilet_seat="with arms",
      shower_chair="with back", handheld_shower=True, non_slip_mat=True, water_heater_f=120,
      pendant="waterproof, stays on in the shower")

    # 5. Bedroom and lighting
    with doc.keep_together():
        doc.heading("5. Bedroom (first floor) and lighting", 2)
        q = summary("Lighting:", light["summary_line"])
        checklist([
            ("Bedroom on the main living floor", "Y", "First-floor bedroom; no stairs needed."),
            ("Bed height suits transfers", "Y", "Bed height 21 inches; transfers on her own using armrests."),
            ("Lamp and phone within reach of bed", "Y", "Bedside lamp with a touch base; cordless phone."),
            ("Night light in bedroom", "Y", "In place."),
            ("Walker at the bedside at night", "Y", "Gets up about once a night to urinate using her walker."),
            ("Glucose tablets at the bedside", "Y", "On the nightstand."),
        ])
    F("safety.lighting", "home_safety_finding", q,
      night_lights=["bedroom", "hallway", "bathroom"], bedside="lamp with a touch base and cordless phone",
      switches="reachable at room entrances")

    # 6. Stairs, basement, second floor
    with doc.keep_together():
        doc.heading("6. Interior stairs, basement and second floor", 2)
        checklist([
            ("Client uses interior stairs", "NA", "Does not use the basement or second-floor stairs during recovery."),
            ("Laundry on the client's living floor", "NA", "Washer and dryer in the basement (caregiver only)."),
            ("Live-in caregiver sleeping area", "Y", "Second-floor bedroom and bathroom."),
        ])

    # 7. Fire, CO, medicines
    with doc.keep_together():
        doc.heading("7. Fire, carbon monoxide and medication storage", 2)
        q = summary("Alarms:", smoke["summary_line"])
        checklist([
            ("Smoke alarm on each floor", "Y", f"Both floors; tested {dg.fmt_date('2026-11-14')}."),
            ("Carbon monoxide alarm on each floor", "Y", f"Both floors; tested {dg.fmt_date('2026-11-14')}."),
            ("Alarm testing schedule", "Y", smoke["details"]),
            ("Opioid stored locked", "Y", f"{opioid['measures'][1]}."),
        ])
    F("safety.smoke_co", "home_safety_finding", q, floors="both",
      tested="2026-11-14", extinguisher="under the kitchen sink", test_schedule="monthly (first Monday)",
      battery_change="March and November")

    # ======================================================================================
    # E. DME
    # ======================================================================================
    section("E. DURABLE MEDICAL EQUIPMENT AND SAFETY DEVICES IN THE HOME", 170)
    dme = fs["dme"]
    q = summary("Present:", dme["summary_line"])
    F("func.dme", "durable_medical_equipment", q, items=dme["items"])
    use = {
        "Front-wheeled rolling walker": "All walking; within reach at all times, including at the bedside at night",
        "Shower chair with back": "Seated showers, first-floor bathroom",
        "Handheld shower head": "Seated showers",
        "Grab bars in the shower and beside the toilet": f"Installed {dg.fmt_date('2026-11-06')}",
        "Raised toilet seat with arms": "First-floor bathroom",
        "Reacher": "Lower-body dressing",
        "Sock aid": "Lower-body dressing",
        "Long-handled sponge": "Washing lower legs and feet",
        "Long-handled shoehorn": "Shoes",
        "Two reusable cold packs": "Knee icing; rotate in the freezer",
        "Medical alert pendant": "Worn at all times, including in the shower",
        "Bedside wireless chime": "Calls for help at night",
        "Locked medication box": "Oxycodone",
        "Weekly AM/PM pill organizer": "Filled by the home health nurse",
        "Home glucose meter": "Glucose checks twice daily",
        "Automatic upper-arm blood pressure cuff": "Blood pressure once daily",
    }
    assert set(use) == set(dme["items"]), set(dme["items"]) ^ set(use)
    half = (len(dme["items"]) + 1) // 2
    left, right = dme["items"][:half], dme["items"][half:]
    rows = []
    for i in range(half):
        r = [CheckCell(True), left[i], use[left[i]]]
        if i < len(right):
            r += [CheckCell(True), right[i], use[right[i]]]
        else:
            r += ["", "", ""]
        rows.append(r)
    doc.table(rows, header=["In home", "Equipment", "Use / location", "In home", "Equipment", "Use / location"],
              col_widths=[0.06, 0.2, 0.24, 0.06, 0.2, 0.24], font_size=7.6,
              align=["center", "left", "left", "center", "left", "left"],
              extra_style=[("ALIGN", (0, 1), (0, -1), "CENTER"), ("ALIGN", (3, 1), (3, -1), "CENTER"),
                           ("LINEAFTER", (2, 0), (2, -1), 1.0, colors.HexColor(GREEN))])
    doc.paragraph("Additional equipment needed: none at this visit. Home modifications are listed in section G.",
                  "small")

    # ======================================================================================
    # F. Emergency readiness
    # ======================================================================================
    section("F. EMERGENCY READINESS", 170)
    doc.paragraph(emerg["summary_line"], "bold")
    F("safety.emergency_plan", "safety_precaution", emerg["summary_line"],
      first_call="911", agency_on_call=agency["after_hours_on_call"], family=f"{leah['name']} {leah['phone_mobile']}",
      code_status=patient["code_status"]["value"], molst_location="refrigerator door",
      measures=emerg["measures"])
    doc.bullets(emerg["measures"], style="small")
    doc.spacer(2)
    alert_row = [alert["name"], alert["relationship"], alert["phone"], f"Account {alert['account']}"]
    doc.table([alert_row,
               [f"{leah['name']} (daughter, health care proxy)", "Priority 1 contact", leah["phone_mobile"],
                "Work " + leah["phone_work"]],
               [f"{ruth['name']} (neighbor)", "Spare house key", ruth["phone_mobile"], "Home " + ruth["phone_home"]],
               ["Juniper Lane on-call line", "24 hours a day, 7 days a week", agency["after_hours_on_call"],
                "Office " + agency["phone"]]],
              header=["Emergency contact / service", "Role", "Phone", "Other"],
              col_widths=[0.36, 0.3, 0.14, 0.2], font_size=8.1)
    F("contact.medical_alert", "contact", " ".join(alert_row), name=alert["name"], phone=alert["phone"],
      account=alert["account"], service="Medical alert pendant service (24/7)")
    doc.paragraph(f"Medical alert: {alert['notes']}", "small")

    # ======================================================================================
    # G. Recommendations
    # ======================================================================================
    section("G. FINDINGS, RECOMMENDATIONS AND PLAN", 220)
    doc.paragraph(recs["summary_line"], "bold")
    F("safety.home_recommendations", "home_safety_recommendation", recs["summary_line"],
      items=["second handrail on the left side of the front steps (Leah arranging)",
             "motion-sensor night light in the kitchen",
             "move everyday kitchen items to counter height"],
      status=recs["status"])
    status = us(recs["status"])
    doc.table([
        ["1", "Add a second handrail on the left side of the front steps", "Entrance (front steps)",
         f"{status}; Leah arranging"],
        ["2", "Add a motion-sensor night light in the kitchen", "Kitchen", status],
        ["3", "Move everyday kitchen items to counter height", "Kitchen", status],
    ], header=["#", "Recommendation", "Area", "Status"], col_widths=[0.04, 0.5, 0.2, 0.26], font_size=8.3)
    doc.heading("Fall precautions for all caregivers", 3)
    doc.bullets(fr["measures"], style="small")
    doc.paragraph(f"Follow-up: open items are re-checked by the RN care manager at supervisory visits "
                  f"(service agreement: {terms['supervision']}).", "small")
    doc.paragraph("Assessment reviewed with the client and her daughter; copy placed in the Juniper Lane client "
                  "binder in the home.", "small")

    with doc.keep_together():
        doc.signature([
            {"label": "Assessor signature", "signature": "Monique Bellamy RN",
             "name": rn["name"], "date": dg.fmt_date(doc_date)},
            {"label": "Client signature", "signature": "Maya R. Ellison", "name": patient["full_name"],
             "date": dg.fmt_date(doc_date)},
            {"label": "Family member present", "signature": "Leah M. Park", "name": f"{leah['name']} (daughter)",
             "date": dg.fmt_date(doc_date)},
        ], columns=2)
        doc.paragraph(f"{rn['name']}  |  Tel {rn['phone']}  |  {rn['email']}  |  After hours: agency on-call "
                      f"{agency['after_hours_on_call']}", "small")

    pages = doc.build()
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=doc_date,
                author=f"{author}, {agency['name']}", facts=facts)
    print(f"{plan['filename']}: {pages} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
