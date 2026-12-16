"""medication_profile: Pharmacy patient medication profile (typed PDF).

SYNTHETIC demonstration record for a fictional patient. Every patient fact is read from
canonical/maya.json; nothing clinical is invented here. The layout follows a community
pharmacy "patient profile" printout: store header, demographics, third-party plans,
allergies, prescribers, an active-prescription summary with a daily dosing schedule, one
detail block per item (label directions, strength, dose, route, frequency, times,
purpose, prescriber, start/stop, fill data, refills, food/special instructions, PRN
rules, auxiliary labels) and the pharmacist's review notes.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402

DOC_ID = "medication_profile"
PRINT_TIME = "10:42"            # time stamp of the printout (layout colour, not a patient fact)
GREEN = "#2E5E4E"
GREEN_TINT = "#DCEBE3"
LABEL_TINT = "#EEF4F0"


# --------------------------------------------------------------------------------------
# helpers
# --------------------------------------------------------------------------------------

def plan_entry(c: dict) -> dict:
    for d in c["documents"]:
        if d.get("doc_id") == DOC_ID:
            return d
    raise SystemExit(f"{DOC_ID}: not in the canonical document plan")


def by_id(items: list[dict]) -> dict[str, dict]:
    return {it["fact_id"]: it for it in items}


def us(iso: str | None) -> str:
    return dg.fmt_date(iso, "us") if iso else ""


def disp(text: str | None) -> str:
    """Canonical free text as printed: ISO dates become MM/DD/YYYY, 'YYYY-MM' becomes MM/YYYY."""
    if not text:
        return ""
    t = re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda mo: f"{mo.group(2)}/{mo.group(3)}/{mo.group(1)}", text)
    return re.sub(r"\b(\d{4})-(\d{2})\b", lambda mo: f"{mo.group(2)}/{mo.group(1)}", t)


def short_prescriber(p: dict) -> str:
    """'Grace Lindqvist, MD' -> 'Lindqvist, G. MD' (dispensing-system style)."""
    name, _, cred = p["name"].partition(", ")
    parts = name.split()
    return f"{parts[-1]}, {parts[0][0]}. {cred}".strip()


def sig_line(m: dict) -> str:
    """The quotable directions line: product name, then the label directions."""
    return f"{m['name']}: {m['sig']}"


def med_fields(m: dict, providers: dict[str, dict], pharmacy: dict) -> dict:
    pres = providers[m["prescriber_fact_id"]]
    f = {
        "name": m["name"], "generic_name": m["generic_name"], "strength": m["strength"],
        "dose": m["dose"], "form": m["form"], "route": m["route"], "frequency": m["frequency"],
        "times": list(m["times"]), "purpose": m["purpose"], "prescriber": pres["name"],
        "start_date": m["start_date"], "end_date": m["end_date"], "rx_number": m["rx_number"],
        "last_fill_date": m["last_fill_date"], "quantity_dispensed": m["quantity_dispensed"],
        "days_supply": m["days_supply"], "refills_remaining": m["refills_remaining"],
        "next_refill_request_by": m["next_refill_request_by"], "pharmacy": pharmacy["name"],
        "sig": m["sig"], "prn": m["prn"], "food_instructions": disp(m["food_instructions"]) or None,
        "special_instructions": disp(m["special_instructions"]),
        "auxiliary_labels": list(m["auxiliary_labels"]),
    }
    if m.get("otc"):
        f["otc"] = True
    if m["prn"]:
        f.update(prn_indication=m["prn_indication"], prn_min_interval_hours=m["prn_min_interval_hours"],
                 prn_max_doses_per_day=m["prn_max_doses_per_day"])
    if m.get("max_daily_dose"):
        f["max_daily_dose"] = m["max_daily_dose"]
    for k in ("controlled_substance_schedule", "course", "planned_review", "device_expiration",
              "prn_repeat_rule"):
        if m.get(k):
            f[k] = disp(m[k]) if k in ("course", "planned_review") else m[k]
    return f


# --------------------------------------------------------------------------------------
# document
# --------------------------------------------------------------------------------------

def detail_block(doc: dg.DocBuilder, m: dict, providers: dict[str, dict]) -> None:
    """One medication: header band, label directions, then a 6-column detail grid."""
    pres = providers[m["prescriber_fact_id"]]
    rx = m["rx_number"] or "OTC"
    if m.get("controlled_substance_schedule"):
        status = f"ACTIVE  |  CONTROLLED SUBSTANCE {m['controlled_substance_schedule']}"
    elif m.get("otc"):
        status = "ACTIVE  |  OVER THE COUNTER"
    elif m["end_date"]:
        status = f"ACTIVE  |  ENDS {us(m['end_date'])}"
    else:
        status = "ACTIVE"
    times = ", ".join(m["times"]) if m["times"] else "As needed only (PRN)"
    stop = us(m["end_date"]) if m["end_date"] else "Ongoing"
    refills = "N/A (OTC)" if m["refills_remaining"] is None else str(m["refills_remaining"])
    refill_by = us(m["next_refill_request_by"]) if m["next_refill_request_by"] else "N/A - no refills"

    L = lambda s: f"<b>{dg.esc(s)}</b>"  # noqa: E731
    rows: list[list[str]] = [
        [L("Strength"), m["strength"], L("Dose"), m["dose"], L("Route"), m["route"]],
        [L("Frequency"), m["frequency"], "", "", L("Dose times"), times],
        [L("Prescriber"), pres["name"], L("Start date"), us(m["start_date"]), L("Stop date"), stop],
        [L("Last filled"), us(m["last_fill_date"]), L("Qty dispensed"), m["quantity_dispensed"],
         L("Days supply"), f"{m['days_supply']} days"],
        [L("Refills left"), refills, L("Reorder by"), refill_by, L("Generic name"), m["generic_name"]],
        [L("Purpose"), m["purpose"], "", "", "", ""],
    ]
    full = [5]                                 # rows whose value spans columns 1..5
    if m.get("course"):
        rows.append([L("Course"), disp(m["course"]), "", "", "", ""])
        full.append(len(rows) - 1)
    if m.get("planned_review"):
        rows.append([L("Planned review"), disp(m["planned_review"]), "", "", "", ""])
        full.append(len(rows) - 1)
    if m.get("max_daily_dose") and not m["prn"]:
        rows.append([L("Daily maximum"), m["max_daily_dose"], "", "", "", ""])
        full.append(len(rows) - 1)
    if m["prn"]:
        prn = f"As needed for: {m['prn_indication']}."
        if m.get("prn_min_interval_hours"):
            prn += f" At least {m['prn_min_interval_hours']} hours between doses."
        if m.get("prn_repeat_rule"):
            prn += f" {m['prn_repeat_rule']}."
        prn += f" Maximum: {m['max_daily_dose']}."
        rows.append([L("PRN rules"), prn, "", "", "", ""])
        full.append(len(rows) - 1)
    if m["food_instructions"]:
        rows.append([L("Food / fluids"), disp(m["food_instructions"]), "", "", "", ""])
        full.append(len(rows) - 1)
    rows.append([L("Special instructions"), disp(m["special_instructions"]), "", "", "", ""])
    full.append(len(rows) - 1)
    aux = "; ".join(m["auxiliary_labels"]) if m["auxiliary_labels"] else "-"
    rows.append([L("Aux labels"), aux, "", "", "", ""])
    full.append(len(rows) - 1)

    style: list[tuple] = [("BACKGROUND", (0, 0), (0, -1), dg.to_color(LABEL_TINT)),
                          ("TOPPADDING", (0, 0), (-1, -1), 1.6), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.2)]
    for r in range(5):
        if r != 1:
            style += [("BACKGROUND", (2, r), (2, r), dg.to_color(LABEL_TINT))]
        style += [("BACKGROUND", (4, r), (4, r), dg.to_color(LABEL_TINT))]
    style.append(("SPAN", (1, 1), (3, 1)))
    for r in full:
        style.append(("SPAN", (1, r), (5, r)))

    with doc.keep_together():
        doc.spacer(5)
        doc.table([[f"<b>{dg.esc(rx)}</b>", f"<b>{dg.esc(m['name'].upper())}</b>", f"<b>{dg.esc(status)}</b>"]],
                  col_widths=[0.13, 0.52, 0.35], font_size=8, zebra=False, grid="none",
                  align=["left", "left", "right"],
                  extra_style=[("BACKGROUND", (0, 0), (-1, -1), dg.to_color(GREEN_TINT)),
                               ("LINEABOVE", (0, 0), (-1, 0), 1.0, dg.to_color(GREEN)),
                               ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)])
        doc.paragraph(f"<b>{dg.esc(sig_line(m))}</b>", style="body_tight", spaceBefore=2.5, spaceAfter=2.5,
                      fontSize=8.6)
        doc.table(rows, col_widths=[0.115, 0.215, 0.115, 0.2, 0.115, 0.24], font_size=7.3, zebra=False,
                  grid="full", extra_style=style)


def main() -> int:
    c = dg.load_canonical()
    plan = plan_entry(c)
    doc_date = plan["document_date"]
    pt = c["patient"]
    providers = by_id(c["providers"])
    pharmacy = providers["provider.pharmacy_cobblestone"]
    pcp = providers["provider.pcp_lindqvist"]
    ortho = providers["provider.ortho_feldhaus"]
    meds = c["medications"]
    med = by_id(meds)
    allergies = c["allergies"]
    payer = pt["payer"]
    rph = plan["author_person"]                               # "Alan Mercer, RPh"
    pharm_id = pt["other_identifiers"]["pharmacy_patient_id"]
    addr = pt["address"]
    phone = pt["phone"]
    dob = pt["dob_display"]

    path = dg.packet_path(plan["filename"])
    lh = dg.Letterhead(
        org=pharmacy["name"], address_lines=[pharmacy["address"]],
        phone=pharmacy["phone"], fax=pharmacy["fax"],
        tagline=f"Refill line {pharmacy['refill_line']}  |  NCPDP {pharmacy['ncpdp']}",
        logo="pill", color=GREEN, accent="#8CC3A8", style="centered",
    )
    doc = dg.DocBuilder(
        path, title=plan["title"], author=f"{rph} ({pharmacy['name']})",
        subject="Patient medication profile - synthetic demonstration record",
        document_date=doc_date, letterhead=lh,
        running_header=f"{pt['last_name'].upper()}, {pt['first_name'].upper()} {pt['middle_initial']}.  |  "
                       f"DOB {dob}  |  Patient ID {pharm_id}",
        footer_left=f"Patient Medication Profile - printed {us(doc_date)} {PRINT_TIME} - RxSYN Dispensing v8 (synthetic)",
        base_font="Arial", font_size=9, accent=GREEN, margins=(50, 50, 54, 58),
    )

    # ----- title ---------------------------------------------------------------------------
    doc.title_block(
        "PATIENT MEDICATION PROFILE",
        subtitle="Active prescriptions, over-the-counter items and allergy record - prepared for patient and caregiver review",
        meta=[("Printed", f"{us(doc_date)} {PRINT_TIME}"), ("Profile as of", us(doc_date)),
              ("Pharmacist", rph), ("Patient ID", pharm_id)])

    # ----- patient -------------------------------------------------------------------------
    doc.heading("Patient", 1)
    doc.label_values([
        ("Patient name", pt["full_name"]), ("Date of birth", f"{dob} (age {pt['age']})"),
        ("Sex", pt["sex"]), ("Language", pt["language"]),
        ("Address", addr["single_line"]), ("County", addr["county"]),
        ("Home phone", phone["home"]), ("Mobile phone", phone["mobile"]),
        ("Email", phone["email"]), ("Primary prescriber", pcp["name"]),
    ], columns=2, label_width=88)

    # ----- coverage --------------------------------------------------------------------------
    doc.heading("Prescription Coverage and Third-Party Plans", 1)
    doc.table([
        ["Part D (primary for prescriptions)", payer["part_d"]],
        ["Medical (Part B items)", f"{payer['primary']} - Medicare number {payer['medicare_number']}"],
        ["Supplement", payer["supplement"]],
    ], header=["Plan", "Plan name and identifiers"], col_widths=[0.27, 0.73], font_size=8.2,
        bold_first_col=True)

    # ----- allergies ---------------------------------------------------------------------------
    doc.heading("Allergies and Adverse Drug Reactions", 1)
    allergy_rows = []
    for a in allergies:
        detail = disp(a.get("verification") or a.get("scope") or a.get("notes") or "")
        allergy_rows.append([f"<b>{dg.esc(a['summary_line'])}</b>.  {dg.esc(a['type'].capitalize())} allergy. "
                             f"{dg.esc(detail)}."])
    doc.table(allergy_rows, header=["Allergen - reaction - severity, with notes on file"], font_size=8.2,
              header_bg="#F6D5D5", extra_style=[("BOX", (0, 0), (-1, -1), 1.1, dg.to_color("#9B1C1C"))])
    doc.paragraph("Allergy screening runs automatically on every new prescription and refill. "
                  "Tell the pharmacist about any new reaction.", style="tiny")

    # ----- prescribers ---------------------------------------------------------------------------
    doc.heading("Prescribers on File", 1)
    for p in (pcp, ortho):
        doc.paragraph(f"<b>{dg.esc(p['name'])}</b> - {dg.esc(p['specialty'])}, {dg.esc(p['organization'])}. "
                      f"{dg.esc(p['address'])}. Tel {p['phone']}; after hours {p['after_hours']}; fax {p['fax']}.",
                      style="body_tight")
        doc.spacer(3)

    # ----- dispensing pharmacy ---------------------------------------------------------------------
    doc.heading("Dispensing Pharmacy", 2)
    doc.paragraph(f"<b>{dg.esc(pharmacy['name'])}</b>, {dg.esc(pharmacy['address'])} - "
                  f"Tel {pharmacy['phone']} - Refills {pharmacy['refill_line']} - Fax {pharmacy['fax']}",
                  style="body_tight")
    doc.paragraph(f"Hours: {pharmacy['hours']}. Delivery: {pharmacy['delivery']}. "
                  f"Pharmacist in charge: {rph}.", style="small")

    # ----- pharmacist notes (profile-level notes print on the first page) ---------------------
    asp, apap, oxy = med["med.aspirin"], med["med.acetaminophen"], med["med.oxycodone"]
    doc.heading("Pharmacist Notes on Profile", 2)
    doc.bullets([
        f"Aspirin 81 mg is a {asp['days_supply']}-day course after knee replacement: stop after the evening "
        f"dose on {us(asp['end_date'])}. No refills on file.",
        f"Acetaminophen limit: {apap['max_daily_dose']}. Check cold, flu and sleep products for acetaminophen or APAP.",
        f"Oxycodone is a Schedule II controlled substance ({oxy['controlled_substance_schedule']}): no refills; a new "
        "prescription from the surgeon's office is required. Unused tablets can be returned to the take-back "
        "kiosk at this pharmacy.",
        "Glipizide half tablets are prepared by the home health nurse when filling the weekly organizer. "
        "Bring this profile and all bottles to appointments.",
    ], style="small", bullet="-")

    # ----- summary table -----------------------------------------------------------------------------
    doc.page_break()
    doc.heading("Active Medication Summary", 1)
    rows = []
    for m in meds:
        rx = m["rx_number"].replace("RX ", "") if m["rx_number"] else "OTC"
        qty = m["quantity_dispensed"].replace(" (over-the-counter bottle)", "").replace(" (1 twin pack)", "")
        refills = "-" if m["refills_remaining"] is None else str(m["refills_remaining"])
        if m["end_date"]:
            status = f"Ends {us(m['end_date'])}"
        elif m["prn"]:
            status = "Active (PRN)"
        elif m.get("otc"):
            status = "Active (OTC)"
        else:
            status = "Active"
        rows.append([rx, m["name"], us(m["last_fill_date"]), qty, str(m["days_supply"]), refills,
                     short_prescriber(providers[m["prescriber_fact_id"]]), status])
    doc.table(rows, header=["Rx #", "Medication", "Last fill", "Qty", "Days", "Refills", "Prescriber", "Status"],
              col_widths=[40, 168, 46, 66, 26, 32, 70, 64], font_size=7.4,
              align=["left", "left", "left", "left", "center", "center", "left", "left"])
    doc.paragraph("Rx # = prescription number on the bottle label. Refills = refills remaining on the current "
                  "prescription. OTC = over-the-counter item recorded on the profile at the patient's request.",
                  style="tiny")

    # ----- dosing schedule ------------------------------------------------------------------------------
    doc.heading("Daily Dosing Schedule (scheduled medicines)", 1)
    doc.paragraph("Times are the patient's daily schedule recorded with the prescriptions. "
                  "As-needed and emergency medicines are listed below the grid.", style="small")
    slots = sorted({t for m in meds for t in m["times"]})
    sched_rows = []
    for m in sorted((m for m in meds if m["times"]), key=lambda m: (m["times"][0], m["name"])):
        qty = m["dose"].split("(")[-1].rstrip(")") if "(" in m["dose"] else m["dose"]
        sched_rows.append([m["name"]] + [qty if t in m["times"] else "" for t in slots])
    doc.table(sched_rows, header=["Medicine"] + slots, col_widths=[0.42] + [0.58 / len(slots)] * len(slots),
              font_size=7.6, align=["left"] + ["center"] * len(slots))
    doc.spacer(3)
    for m in (m for m in meds if m["prn"]):
        doc.paragraph(f"<b>As needed:</b> {dg.esc(m['name'])} - {dg.esc(m['frequency'])}; "
                      f"maximum {dg.esc(m['max_daily_dose'])}.", style="small")

    # ----- detail blocks ------------------------------------------------------------------------------
    doc.heading("Medication Detail", 1)
    doc.paragraph("Each block shows the directions on file (as printed on the prescription label), followed by the "
                  "dispensing record and the counseling points on file.", style="small")
    for m in meds:
        detail_block(doc, m, providers)

    # ----- pharmacist review sign-off ------------------------------------------------------------------------
    with doc.keep_together():
        doc.spacer(4)
        doc.paragraph("Pharmacist review of this profile completed. *** End of profile ***", style="small")
        doc.signature([{"label": "Pharmacist signature", "signature": rph.split(",")[0],
                        "name": f"{rph}, Pharmacist in charge", "date": us(doc_date)}], columns=2)
    doc.paragraph("This profile lists prescriptions dispensed by this pharmacy and over-the-counter items recorded at "
                  "the patient's request. It may not include medicines filled elsewhere.", style="tiny")
    pages = doc.build()

    # ----- facts --------------------------------------------------------------------------------------
    facts = [
        dg.fact("patient.identity", "patient", f"Patient name {pt['full_name']} Date of birth {dob} (age {pt['age']})",
                name=pt["full_name"], dob=pt["dob"], age=pt["age"], sex=pt["sex"], language=pt["language"],
                pharmacy_patient_id=pharm_id),
        dg.fact("patient.address", "patient", f"Address {addr['single_line']}", address=addr["single_line"],
                street=addr["street"], city=addr["city"], state=addr["state"], zip=addr["zip"],
                county=addr["county"]),
        dg.fact("patient.phone", "patient", f"Home phone {phone['home']} Mobile phone {phone['mobile']}",
                home=phone["home"], mobile=phone["mobile"], email=phone["email"]),
        dg.fact("patient.payer", "patient", f"Part D (primary for prescriptions) {payer['part_d'].split(', RxPCN')[0]}",
                part_d=payer["part_d"], primary=payer["primary"], medicare_number=payer["medicare_number"],
                supplement=payer["supplement"]),
    ]
    for a in allergies:
        facts.append(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"], type=a["type"],
                             reaction=a["reaction"], severity=a["severity"]))
    for m in meds:
        facts.append(dg.fact(m["fact_id"], "medication", sig_line(m), fields=med_fields(m, providers, pharmacy)))
    facts.append(dg.fact("provider.pharmacy_cobblestone", "provider",
                         f"{pharmacy['name']}, {pharmacy['address']} - Tel {pharmacy['phone']} - Refills "
                         f"{pharmacy['refill_line']} - Fax {pharmacy['fax']}",
                         name=pharmacy["name"], address=pharmacy["address"], phone=pharmacy["phone"],
                         refill_line=pharmacy["refill_line"], fax=pharmacy["fax"], hours=pharmacy["hours"],
                         delivery=pharmacy["delivery"], pharmacist=rph, ncpdp=pharmacy["ncpdp"]))
    for p in (pcp, ortho):
        facts.append(dg.fact(p["fact_id"], "provider", f"{p['name']} - {p['specialty']}, {p['organization']}.",
                             name=p["name"], specialty=p["specialty"], organization=p["organization"],
                             address=p["address"], phone=p["phone"], after_hours=p["after_hours"], fax=p["fax"]))
    assigned, have = set(plan["facts"]), {f["fact_id"] for f in facts}
    if assigned != have:
        raise SystemExit(f"{DOC_ID}: fact mismatch, missing {sorted(assigned - have)}, extra {sorted(have - assigned)}")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=plan["category"], document_date=doc_date,
                author=f"{rph}, {pharmacy['name']}", facts=facts)
    print(f"{path.name}: {pages} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
