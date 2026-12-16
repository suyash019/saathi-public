"""incident_report_form: blank Juniper Lane Home Care (Synthetic) incident / accident report.

SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use.

A two-page agency incident report kept blank in the client binder, with the client header,
known risks, the caregivers who may report and the notification list prefilled. The layout
follows common home care incident forms (reporter, date/time/location, type of incident,
factual description, fall details, injury body map, actions taken, notifications, witnesses,
signatures, supervisor follow-up). Every prefilled value comes from
tools/docgen/canonical/maya.json; everything else is a blank field.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
import _w6_common as w  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.platypus import Paragraph, Table, TableStyle  # noqa: E402

DOC_ID = "incident_report_form"


def body_map(c, wd, ht):
    """Front and back outline figures for marking injuries (vector only, no text inside)."""
    c.saveState()
    c.setStrokeColor(colors.HexColor("#555555"))
    c.setLineWidth(0.8)
    fig_h = ht - 14
    for k, cx in enumerate((wd * 0.27, wd * 0.73)):
        s = fig_h / 100.0
        top = ht - 4
        c.circle(cx, top - 7 * s, 6.5 * s, stroke=1, fill=0)                        # head
        c.line(cx - 2 * s, top - 13.5 * s, cx - 2 * s, top - 16 * s)                # neck
        c.line(cx + 2 * s, top - 13.5 * s, cx + 2 * s, top - 16 * s)
        c.roundRect(cx - 11 * s, top - 52 * s, 22 * s, 36 * s, 5 * s, stroke=1, fill=0)   # torso
        for sgn in (-1, 1):
            p = c.beginPath()                                                        # arm
            p.moveTo(cx + sgn * 11 * s, top - 18 * s)
            p.lineTo(cx + sgn * 19 * s, top - 40 * s)
            p.lineTo(cx + sgn * 21 * s, top - 55 * s)
            p.lineTo(cx + sgn * 17 * s, top - 55 * s)
            p.lineTo(cx + sgn * 15 * s, top - 41 * s)
            p.lineTo(cx + sgn * 10.5 * s, top - 28 * s)
            c.drawPath(p, stroke=1, fill=0)
            p = c.beginPath()                                                        # leg
            p.moveTo(cx + sgn * 1 * s, top - 52 * s)
            p.lineTo(cx + sgn * 2 * s, top - 96 * s)
            p.lineTo(cx + sgn * 9 * s, top - 96 * s)
            p.lineTo(cx + sgn * 10.5 * s, top - 52 * s)
            c.drawPath(p, stroke=1, fill=0)
            c.circle(cx + sgn * 5.5 * s, top - 73 * s, 2.2 * s, stroke=1, fill=0)  # knee marker
        if k == 1:
            c.line(cx, top - 20 * s, cx, top - 50 * s)                               # spine line (back)
    c.restoreState()
    c.saveState()
    c.setFont("Helvetica-Bold", 7)
    c.drawCentredString(wd * 0.27, 1, "FRONT")
    c.drawCentredString(wd * 0.73, 1, "BACK")
    c.setFont("Helvetica", 6.5)
    c.drawString(wd * 0.27 - 34, ht - 30, "R")
    c.drawString(wd * 0.27 + 30, ht - 30, "L")
    c.drawString(wd * 0.73 - 34, ht - 30, "L")
    c.drawString(wd * 0.73 + 30, ht - 30, "R")
    c.restoreState()


def main() -> int:
    c = w.canon()
    pl = w.plan(c, DOC_ID)
    p, a, cg = c["patient"], c["agency"], c["caregiver"]
    relief = cg["weekend_relief"]
    cm = w.by_id(c, "provider.care_manager_bellamy")
    leah = w.by_id(c, "contact.leah_park")
    hh = w.by_id(c, "provider.home_health_thistlewood")
    ortho = w.by_id(c, "provider.ortho_feldhaus")
    pcp = w.by_id(c, "provider.pcp_lindqvist")
    hosp = w.by_id(c, "provider.hospital_wrenfield")
    fall = w.by_id(c, "safety.fall_risk")
    asa = w.by_id(c, "med.aspirin")
    molst = c["advance_directives"]["molst"]
    date = pl["document_date"]
    path = dg.packet_path(pl["filename"])
    if_fall = next(m for m in fall["measures"] if m.startswith("If she falls"))
    street, city = w.split_address(a["address"])

    doc = dg.DocBuilder(
        path, title=pl["title"], author=f"{cm['name']}, {a['name']}",
        subject="Blank agency incident report with client header prefilled (synthetic)", document_date=date,
        letterhead=w.jlhc_letterhead(c, department="Quality and Risk Management", tagline=None),
        running_header=f"INCIDENT / ACCIDENT REPORT  |  {p['full_name']}  |  Client ID {a['client_id']}",
        footer_left="JLHC Form IR-01 (Rev. 06/2026)   CONFIDENTIAL - quality improvement record",
        margins=(40, 40, 40, 52), font_size=8.6, accent=w.JLHC_GREEN)
    W = doc.width
    tbl = w.section_table

    hdr = Table([[Paragraph("<b>INCIDENT / ACCIDENT REPORT</b>", doc.style("title", fontSize=15, leading=18)),
                  Paragraph("Report no. (office) ____________", doc.style("body", fontSize=8.4, alignment=2))]],
                colWidths=[W * 0.62, W * 0.38])
    hdr.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "BOTTOM"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                             ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
    doc.add(hdr)
    doc.paragraph("For any fall or near fall, injury, medication event, change in condition, emergency call, "
                  "abuse or neglect allegation, damage or complaint.",
                  style="small", fontSize=7.6, spaceAfter=3, textColor=colors.HexColor("#444444"))
    doc.note(
        "1. Make sure the client is safe; call 911 for any emergency.  2. Call the care manager right away "
        f"(after hours the Agency on-call line {a['after_hours_on_call']}).  3. Complete this form before the end "
        "of your shift, in ink, in your own words: facts only - what you saw, heard and did. Do not guess or "
        "assign blame.  4. Do not copy this report into the daily care log; write only \"incident report "
        f"completed\" there.  5. Return the completed form to {a['name']}, {street}, {city} - fax {a['fax']} or "
        f"{a['email']} - within 24 hours.", title="Caregiver instructions")

    # 1. client --------------------------------------------------------------------------
    doc.heading("1. Client information", 1)
    w.kv_grid(doc, [
        ("Client name", p["full_name"], "Date of birth", p["dob_display"]),
        ("Client ID", a["client_id"], "Code status", f"{p['code_status']['value']} (MOLST on refrigerator door)"),
        ("Address", p["address"]["single_line"]),
        ("Emergency contact", f"{leah['name']} (daughter; health care proxy agent) - mobile {leah['phone_mobile']}"),
        ("Known risks", f"{fall['title']} - walker within reach, standby for walking and stairs. "
                        f"On aspirin through {w.us(asa['end_date'])}: check for bruising or bleeding after any fall. "
                        "Allergies: peanuts (anaphylaxis), shellfish, penicillin."),
    ], widths=(0.15, 0.37, 0.13, 0.35), font_size=8.0)
    assert molst["location"].startswith("Original on the refrigerator door")

    # 2. reporter ------------------------------------------------------------------------
    doc.heading("2. Person completing this report", 1)
    cg_line = f"{cg['name']}, HHA - live-in caregiver - {cg['phone']}"
    rel_line = f"{relief['name']}, {relief['credentials']} - weekend relief - {relief['phone']}"
    tbl(doc, [[w.boxes([(cg_line, False)], size=7.8)], [w.boxes([(rel_line, False)], size=7.8)],
              ["[ ] Other (name, title, phone): ________________________________________________"]],
        [1.0], font_size=7.8, valign="MIDDLE", grid="box")
    tbl(doc, [["Date of report: ______________", "Time of report: ________", "Shift: [ ] Live-in day  [ ] Night  [ ] Relief"]],
        [0.33, 0.25, 0.42], font_size=7.8, valign="MIDDLE")

    # 3. incident ------------------------------------------------------------------------
    doc.heading("3. When and where", 1)
    tbl(doc, [["Date of incident: ______________", "Time (24-hour): ________",
               w.boxes(["Witnessed", "Not witnessed / found"], size=7.6, gap=8)]],
        [0.33, 0.25, 0.42], font_size=7.8, valign="MIDDLE")
    doc.checkboxes(["Bedroom", "Bathroom", "Kitchen", "Living room / recliner", "Hallway",
                    "Front steps", "Driveway / outside", "Vehicle", "Appointment / community", "Other: ________"],
                   prompt="Location:", font_size=7.8, bold_prompt=True)

    doc.heading("4. Type of incident (check all that apply)", 1)
    types = [
        ["Fall", "Near fall (lowered to floor or caught)", "Found on the floor"],
        ["Injury: bruise, skin tear, cut, burn", "Hit head", "Incision opened or bleeding"],
        ["Medication: missed or refused dose", "Medication: wrong time or wrong dose", "Oxycodone: extra or early dose"],
        ["Low blood sugar (below 70 mg/dL)", "Allergic reaction / epinephrine used", "Chest pain or trouble breathing"],
        ["New confusion or change in condition", "911 call / ER visit / admission", "Equipment: walker, pendant, chair"],
        ["Property damage or loss", "Caregiver injury", "Allegation of abuse, neglect or exploitation"],
        ["Client or family complaint", "Other: ______________________", ""],
    ]
    tbl(doc, [[w.boxes([t], size=7.6) if t else "" for t in row] for row in types], [0.34, 0.33, 0.33],
        font_size=7.6, valign="MIDDLE", grid="box", row_heights=[13.5] * len(types))

    doc.heading("5. What happened", 1)
    doc.paragraph("Describe events in order: what the client was doing just before, what you saw and heard, "
                  "what the client said (use her words in quotes), and what you did.", style="small",
                  fontSize=7.6, spaceAfter=2)
    tbl(doc, [[""] for _ in range(5)], [1.0], font_size=7.6, row_heights=[15] * 5, grid="horizontal")

    # page 2 ---------------------------------------------------------------------------------
    doc.page_break()
    doc.heading("6. Fall details (complete for any fall or near fall)", 1)
    q = [
        ("Walker within reach?", ["Yes", "No"]), ("Using the walker at the time?", ["Yes", "No"]),
        ("Footwear:", ["Non-skid shoes", "Slippers", "Socks only", "Barefoot"]),
        ("Medical alert pendant worn?", ["Yes", "No"]), ("Pendant pressed?", ["Yes", "No"]),
        ("Lighting:", ["Lights / night lights on", "Dark"]), ("Floor:", ["Dry and clear", "Wet", "Clutter or cord"]),
        ("Hit her head?", ["Yes", "No", "Unknown"]), ("Got up with help of:", ["Self", "Caregiver", "EMS"]),
    ]
    rows = []
    for i in range(0, len(q), 2):
        rows.append([w.boxes(q[i][1], size=7.4, gap=6, prompt=q[i][0]),
                     w.boxes(q[i + 1][1], size=7.4, gap=6, prompt=q[i + 1][0]) if i + 1 < len(q) else ""])
    tbl(doc, rows, [0.5, 0.5], font_size=7.4, valign="MIDDLE")
    doc.spacer(3)
    rt = Table([[Paragraph(f"<b>Remember - {dg.esc(fall['title'])}.</b> {dg.esc(if_fall)}.",
                           doc.style("cell", fontSize=8, leading=10))]], colWidths=[W])
    rt.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 1.0, colors.HexColor("#9B1C1C")),
                            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#FBEDED")),
                            ("LEFTPADDING", (0, 0), (-1, -1), 5), ("TOPPADDING", (0, 0), (-1, -1), 3),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
    doc.add(rt)

    doc.heading("7. Injury and condition after the incident", 1)
    cst = doc.style("cell", fontSize=7.6)
    left_rows = [
        [w.boxes(["None seen", "Yes - mark on the figures and describe"], size=7.6, gap=8, prompt="Injury:")],
        [Paragraph("Describe: ____________________________________________________", cst)],
        [Paragraph("Pain (0-10): ______   Where: ____________________________________", cst)],
        [Paragraph("Blood glucose (her own meter, if checked): ________ mg/dL at ________", cst)],
        [Paragraph("Blood pressure (if taken): ________ / ________   Pulse ________", cst)],
        [w.boxes(["No change", "Change - describe above"], size=7.6, gap=8, prompt="Right knee incision:")],
        [w.boxes(["Same as usual", "Confused", "Drowsy", "Upset"], size=7.6, gap=6, prompt="Alert and oriented:")],
    ]
    left = Table(left_rows, colWidths=[W * 0.62 - 8], rowHeights=[15.5] * len(left_rows))
    left.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                              ("TOPPADDING", (0, 0), (-1, -1), 1), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
    bm = dg.drawing_flowable(W * 0.36, 108, body_map)
    lt = Table([[left, bm]], colWidths=[W * 0.62, W * 0.38])
    lt.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#7A7A7A")),
                            ("LINEBEFORE", (1, 0), (1, 0), 0.4, colors.HexColor("#7A7A7A")),
                            ("LEFTPADDING", (0, 0), (-1, -1), 4), ("TOPPADDING", (0, 0), (-1, -1), 3),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]))
    doc.add(lt)

    doc.heading("8. Actions taken", 1)
    acts = [
        [f"911 called at ________      EMS arrived at ________      Taken to:  [ ] {hosp['name']}   "
         "[ ] Other: ____________________", "", ""],
        ["Epinephrine given at ________", "15-15 rule (juice or tablets) at ____", "First aid / ice / rest: ______________"],
        ["Client refused care or transport [ ]", "Pain medicine taken (time): ________", "Other: ______________________"],
    ]
    tbl(doc, acts, [0.31, 0.31, 0.38], font_size=7.4, valign="MIDDLE", extra=[("SPAN", (0, 0), (2, 0))])

    doc.heading("9. Notifications", 1)
    notif = [
        ["911 / EMS (emergencies)", "911", "", "", ""],
        ["Agency on-call (after hours)", f"{a['after_hours_on_call']}", "", "", ""],
        ["Care manager", f"{cm['name']} {cm['phone']}", "", "", ""],
        ["Daughter / health care proxy agent", f"{leah['name']} {leah['phone_mobile']}", "", "", ""],
        ["Home health nurse line (24 hours)", f"{hh['name']} {hh['after_hours']}", "", "", ""],
        ["Surgeon's office", f"{ortho['name']} {ortho['phone']} (after hours {ortho['after_hours']})", "", "", ""],
        ["Primary care physician", f"{pcp['name']} {pcp['phone']}", "", "", ""],
    ]
    tbl(doc, notif, [0.24, 0.46, 0.10, 0.08, 0.12], header=["Who", "Name and number", "Date", "Time", "Notified by"],
        font_size=7.4, zebra=True, valign="MIDDLE", row_heights=[None] + [12] * len(notif))

    doc.heading("10. Witnesses", 1)
    tbl(doc, [["", "", ""], ["", "", ""]], [0.40, 0.30, 0.30], header=["Name", "Relationship", "Phone"],
        font_size=7.4, row_heights=[None, 12, 12])

    lab = doc.style("cell", fontSize=6.8, textColor=colors.HexColor("#333333"))
    sig_labels = ("Signature of person reporting", "", "Date / time", "", "Received by care manager", "",
                  "Date / time")
    sg = Table([[""] * 7, [Paragraph(t_, lab) if t_ else "" for t_ in sig_labels]],
               colWidths=[W * 0.33, W * 0.03, W * 0.13, W * 0.05, W * 0.30, W * 0.03, W * 0.13], rowHeights=[24, 10])
    sg.setStyle(TableStyle([("LINEABOVE", (col, 1), (col, 1), 0.6, colors.black) for col in (0, 2, 4, 6)]
                           + [("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                              ("TOPPADDING", (0, 1), (-1, 1), 1), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    doc.add(sg)

    doc.heading("11. Supervisor follow-up (office use)", 1)
    tbl(doc, [
        [w.boxes(["Phone", "Home visit"], size=7.4, gap=6, prompt="Client contacted by:"),
         w.boxes(["Minor", "Moderate", "Serious"], size=7.4, gap=6, prompt="Level:")],
        [w.boxes(["Environment", "Equipment", "Health change", "Medication", "Communication", "Staffing"], size=7.4,
                 gap=6, prompt="Contributing factors:"), ""],
        ["Corrective actions: ________________________________________________________", ""],
        [w.boxes(["Yes", "No"], size=7.4, gap=6, prompt="Care plan updated?"),
         "Date closed: ____________   Care manager initials: ______"],
    ], [0.6, 0.4], font_size=7.4, valign="MIDDLE",
        extra=[("SPAN", (0, 1), (1, 1)), ("SPAN", (0, 2), (1, 2))])
    doc.build()

    F = dg.fact
    facts = [
        F("patient.identity", "patient", f"{p['full_name']} Date of birth {p['dob_display']}",
          full_name=p["full_name"], dob=p["dob"], client_id=a["client_id"]),
        F("patient.address", "patient", p["address"]["single_line"], street=p["address"]["street"],
          city=p["address"]["city"], state=p["address"]["state"], zip=p["address"]["zip"]),
        F("agency.juniper_lane", "agency", f"{a['name']}, {street}, {city} - fax {a['fax']}",
          name=a["name"], address=a["address"], fax=a["fax"], email=a["email"],
          after_hours_on_call=a["after_hours_on_call"]),
        F("provider.care_manager_bellamy", "provider", f"Care manager {cm['name']} {cm['phone']}",
          name=cm["name"], role="Care manager", phone=cm["phone"]),
        F("contact.leah_park", "contact",
          f"{leah['name']} (daughter; health care proxy agent) - mobile {leah['phone_mobile']}",
          name=leah["name"], relationship="Daughter; health care proxy agent", phone_mobile=leah["phone_mobile"]),
        F("caregiver.profile", "caregiver", cg_line, name=cg["name"], credentials="HHA", role=cg["role"],
          phone=cg["phone"]),
        F("safety.fall_risk", "safety_precaution", f"Remember - {fall['title']}. {if_fall}.",
          title=fall["title"], if_she_falls=if_fall),
    ]
    assert {f["fact_id"] for f in facts} == set(pl["facts"])
    dg.finalize(DOC_ID, path=path, title=pl["title"], category=pl["category"], document_date=date,
                author=f"{cm['name']} ({a['name']})", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
