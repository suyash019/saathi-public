"""service_agreement: Juniper Lane Home Care (Synthetic) client service agreement (typed PDF).

Live-in plus interim hourly private-duty home care agreement signed 2026-11-17 by the client
and the agency RN care manager, before a caregiver was named (schedule terms only).
Every patient/agency fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
import _w6_common as w  # noqa: E402

DOC_ID = "service_agreement"


def main() -> int:
    c = w.canon()
    pl = w.plan(c, DOC_ID)
    p, a, cg = c["patient"], c["agency"], c["caregiver"]
    terms, interim = a["service_terms"], a["interim_service"]
    duty, brk, sleep, off, relief = cg["duty_hours"], cg["breaks"], cg["sleep"], cg["days_off"], cg["weekend_relief"]
    leah = w.by_id(c, "contact.leah_park")
    cm = w.by_id(c, "provider.care_manager_bellamy")
    hh = w.by_id(c, "provider.home_health_thistlewood")
    date = terms["agreement_date"]                      # 2026-11-17
    live_in_start = terms["live_in_start"]              # 2026-11-30
    relief_start = "2026-12-05"                         # from caregiver.weekend_relief.schedule
    assert relief_start in relief["schedule"]
    path = dg.packet_path(pl["filename"])

    doc = dg.DocBuilder(
        path, title="Client Service Agreement", author=f"{cm['name']}, {a['name']}",
        subject="Live-in and hourly private-duty home care service agreement (synthetic)",
        document_date=date, letterhead=w.jlhc_letterhead(c),
        running_header=f"CLIENT SERVICE AGREEMENT  |  {p['full_name']}  |  Client ID {a['client_id']}",
        footer_left="JLHC Form SA-02 Live-In/Hourly (Rev. 06/2026)   Client initials ______",
        font_size=9, accent=w.JLHC_GREEN)

    doc.title_block("CLIENT SERVICE AGREEMENT",
                    subtitle="Private-duty (non-medical) home care - live-in and hourly services",
                    meta=[("Agreement date", w.us(date)), ("Client ID", a["client_id"]),
                          ("Hourly visits begin", w.us(interim["start"])),
                          ("Live-in service begins", w.us(live_in_start))])
    doc.paragraph(
        f"This Client Service Agreement (the \"Agreement\") is made on {dg.fmt_date(date, 'long')} between "
        f"{a['name']} (the \"Agency\") and the client named below (the \"Client\"), after the in-home "
        f"assessment completed by the Agency's registered nurse care manager on the same date. The Agency's "
        f"written Care Plan for the Client is part of this Agreement and is updated as the Client's needs change.",
        style="body")

    # 1. Parties --------------------------------------------------------------------------
    doc.heading("1. Parties and contacts", 1)
    w.kv_grid(doc, [
        ("Client name", p["full_name"], "Date of birth", p["dob_display"]),
        ("Service address", p["address"]["single_line"]),
        ("Client phone", f"{p['phone']['home']} (home)  /  {p['phone']['mobile']} (mobile)"),
        ("Billing contact", f"{leah['name']} (daughter), {leah['phone_mobile']}, {leah['email']}"),
        ("Agency", f"{a['name']}, {a['address']}"),
        ("Agency license", a["license"], "Office / on-call", f"{a['phone']} / {a['after_hours_on_call']}"),
        ("Care manager", f"{cm['name']}, {cm['phone']}, {cm['email']}"),
    ], widths=(0.15, 0.37, 0.14, 0.34), font_size=8.6)
    doc.paragraph(f"Agency office hours: {a['office_hours']}. Agency fax {a['fax']}; email {a['email']}.",
                  style="small")

    # 2. Services ---------------------------------------------------------------------------
    doc.heading("2. Services", 1)
    doc.paragraph(f"<b>Services to be provided:</b> {dg.esc(terms['services'])}.")
    doc.paragraph(
        "Tasks, times and the Client's preferences are listed in the Care Plan. The Agency provides "
        "non-medical home care only. Skilled nursing and physical therapy are provided separately by the "
        f"Client's Medicare-certified home health agency, {hh['name']}, and are not part of this Agreement.",
        style="body")
    doc.heading("Schedule of service", 3)
    w.section_table(doc, [
        ["Interim hourly visits", "Monday-Friday 09:00-13:00", f"{w.us(interim['start'])} to {w.us(interim['end'])}"],
        ["Live-in caregiver", "Monday 07:00 to Saturday 07:00", f"Weekly, starting Monday {w.us(live_in_start)}"],
        ["Weekend relief live-in caregiver", "Saturday 07:00 to Monday 07:00",
         f"Weekly, first weekend Saturday {w.us(relief_start)}"],
    ], [0.3, 0.3, 0.4], header=["Service", "Days and times", "Dates"], font_size=8.4)
    doc.spacer(3)
    doc.paragraph(
        "Interim hourly personal care visits Monday-Friday 09:00-13:00 from 11/18/2026 to 11/27/2026 (no visit "
        "Thursday 11/26/2026, Thanksgiving) help with bathing, dressing, exercise reminders and light housekeeping "
        "while the Client's daughter works remotely from the Client's home.", style="body")
    doc.paragraph(
        "Assigned caregivers will be named by the Agency before live-in service begins and introduced to the "
        "Client at an orientation visit with the care manager. The Agency may send a qualified substitute "
        "caregiver when the assigned caregiver is unavailable and will tell the Client in advance whenever possible.",
        style="body")

    # 3. Live-in terms -----------------------------------------------------------------------
    doc.heading("3. Live-in caregiver hours, breaks, sleep period and days off", 1)
    doc.paragraph(
        "The parties agree in writing to the following live-in schedule terms. Live-in caregivers are "
        "employees of the Agency; the Agency pays their wages, including any interrupted break or sleep time.",
        style="body")
    sleep_text = (f"{sleep['summary']}. The Client may call the caregiver at night with the bedside wireless chime "
                  "(for emergencies or for help to the bathroom). Any interruption is written in the night section of "
                  "the daily care log and reported to the Agency; interrupted sleep time is paid.")
    brk_text = (f"Daily 2-hour break {brk['daily_break_start']}-{brk['daily_break_end']} while the Client rests "
                "(14:30-16:00). Before leaving, the caregiver sets the Client up in the recliner with leg elevated, water, "
                "cordless phone, walker within reach and medical alert pendant on, keeps her mobile phone on and stays "
                "within 15 minutes of the house. On appointment days the break starts after returning home.")
    rows = [
        ["On-duty hours", f"{duty['summary']}."],
        ["Paid hours", f"{duty['paid_hours_per_day']} paid hours per day ({duty['note']})."],
        ["Daily break", brk_text],
        ["Meals", "The caregiver eats meals in the home and remains available during meals (paid time)."],
        ["Sleep period", sleep_text],
        ["Days off", f"{off['summary']}."],
        ["Weekend relief", f"Live-in weekend relief caregiver Saturday 07:00 to Monday 07:00, starting Saturday "
                           f"{w.us(relief_start)}; same daily schedule (on duty 07:00-21:00, break 14:30-16:30, "
                           f"sleep 22:00-06:00)."],
        ["Accommodations", "Private second-floor bedroom and bathroom for the live-in caregiver; the Client sleeps "
                           "in the first-floor bedroom."],
    ]
    w.section_table(doc, rows, [0.17, 0.83], font_size=8.4, zebra=True,
                    extra=[("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold")])

    # 4. Medication reminders -----------------------------------------------------------------
    doc.heading("4. Medication reminders - scope and limits", 1)
    doc.paragraph(
        "The Client manages and takes her own medicines. Caregivers remind, observe and record; the Client "
        "self-administers her medicines from the weekly organizer filled by the home health nurse.", style="body")
    may = ["Remind the Client at the times in the Care Plan and bring the organizer, water and food",
           "Watch the Client take the dose and record it (or a refusal) on the reminder record",
           "For the as-needed pain medicine, record the time and pain score and check the 6-hour interval "
           "and the 3-per-day limit before reminding",
           "Report any missed or refused dose to the care manager the same day",
           "Use the Client's own epinephrine auto-injector in an emergency per Agency policy, then call 911"]
    may_not = ["Fill, refill or rearrange pill organizers, or split tablets",
               "Change, skip, add or hold a dose on their own judgment",
               "Perform fingerstick blood tests (the Client does her own; the caregiver records the result)",
               "Give injections or any injectable medicine (only exception: the emergency epinephrine auto-injector)",
               "Perform skilled nursing tasks such as wound care, dressing changes or catheter care"]
    st = doc.style("cell", fontSize=8.2, leading=10)
    from reportlab.platypus import Paragraph
    # bullet in a TTF font: the built-in Helvetica bullet extracts as "(cid:127)"
    dot = f'<font name="{dg.bullet_font()}">&bull;</font> '
    w.section_table(doc, [[[Paragraph(dot + dg.esc(x), st) for x in may],
                           [Paragraph(dot + dg.esc(x), st) for x in may_not]]],
                    [0.5, 0.5], header=["Caregivers MAY", "Caregivers MAY NOT"], font_size=8.4)

    # 5. Rates ---------------------------------------------------------------------------------
    doc.heading("5. Rates and charges", 1)
    w.section_table(doc, [
        ["Live-in care", terms["rate_live_in"]],
        ["Hourly visits", terms["rate_hourly"]],
        ["Holidays", terms["holiday_rate"]],
        ["Mileage", terms["mileage"].replace("drives Maya", "drives the Client")],
    ], [0.2, 0.8], header=["Service", "Rate"], font_size=8.6, zebra=True)

    # 6. Billing ---------------------------------------------------------------------------------
    doc.heading("6. Billing and payment", 1)
    doc.paragraph(f"<b>Payment source:</b> {dg.esc(p['payer']['private_duty_care'])}.")
    doc.paragraph(f"<b>Billing:</b> {dg.esc(terms['billing'])}.")
    doc.paragraph(
        "Medicare does not pay for private-duty (non-medical) home care. The Client's Medicare home health benefit "
        "(skilled nursing and physical therapy) is billed separately by the home health agency.", style="body")

    # 7. Changes / termination ----------------------------------------------------------------------
    doc.heading("7. Schedule changes, cancellation and termination", 1)
    w.bullets(doc, [
        f"Changes and cancellations: {terms['change_notice']}.",
        f"Termination: {terms['termination_notice']}.",
        "The Agency may suspend a visit immediately if the caregiver's health or safety is at risk and will "
        "call the Client or billing contact the same day.",
        "If the Client is admitted to a hospital or facility, live-in service is suspended and resumes when the "
        "Client returns home and the care manager has updated the Care Plan.",
    ])

    # 8. Supervision ----------------------------------------------------------------------------------
    doc.heading("8. Supervision, communication and emergencies", 1)
    w.bullets(doc, [
        f"Supervision: {terms['supervision']}.",
        f"Care manager {cm['name']} ({cm['phone']}) is the first call for non-emergency concerns; after hours call "
        f"the Agency on-call line {a['after_hours_on_call']}.",
        "In an emergency the caregiver calls 911 first, then the Agency on-call line and the Client's emergency contact.",
        "The caregiver completes a daily care log, kept in the home; the Client and her family may read it at any time.",
    ])

    # 9. Responsibilities ----------------------------------------------------------------------------
    doc.heading("9. Agency and Client responsibilities", 1)
    w.bullets(doc, [
        "The Agency employs, screens, trains and supervises all caregivers, and carries workers' compensation and "
        "liability insurance. Caregivers are bonded.",
        "Caregivers do not accept gifts or money, sign documents for the Client, or use the Client's phone, credit cards or "
        "other property for personal purposes.",
        "The Client provides a safe working environment and tells the Agency about changes in her health, "
        "medicines or schedule.",
        "The Client will not hire an Agency caregiver directly while this Agreement is in effect.",
    ])

    # 10. Acknowledgments and signatures ---------------------------------------------------------------
    doc.cond_page_break(230)
    doc.heading("10. Acknowledgments and signatures", 1)
    for label in ("Client Rights and Responsibilities and the grievance procedure",
                  "Agency privacy notice and the Consent and Release Forms",
                  "Copy of this Agreement and of the Care Plan"):
        doc.checkboxes([("Received", True)], prompt=f"The Client received: {label}", font_size=8.5)
    doc.paragraph(
        "By signing below, the Client agrees to the services, schedule terms and charges in this Agreement. "
        f"Questions or complaints may be made at any time to the care manager or the Agency office ({a['phone']}).",
        style="body")
    doc.signature([
        {"label": "Client signature", "signature": p["full_name"], "name": f"{p['full_name']} (Client)",
         "date": w.us(date)},
        {"label": "Agency representative (Juniper Lane Home Care)", "signature": cm["name"].split(",")[0],
         "name": f"{cm['name']}, RN Care Manager".replace(", RN, RN", ", RN"), "date": w.us(date)},
    ])
    doc.spacer(14)
    w.section_table(doc, [[
        "<b>OFFICE USE ONLY</b>", f"Client file {a['client_id']}", f"Agreement received {w.us(date)}",
        "Entered in scheduling system: ______", "Copy placed in client binder"]],
        [0.16, 0.18, 0.2, 0.25, 0.21], font_size=7.4, grid="box",
        extra=[("BACKGROUND", (0, 0), (-1, -1), dg.to_color("#F2F2F2")),
               ("FONTNAME", (0, 0), (0, 0), "Helvetica-Bold")])
    n = doc.build()
    print(f"built {path.name}: {n} pages")

    # ---------------- manifest facts ----------------
    F = dg.fact
    facts = [
        F("patient.identity", "patient", f"Client name {p['full_name']} Date of birth {p['dob_display']}",
          name=p["full_name"], dob=p["dob"], client_id=a["client_id"]),
        F("patient.address", "patient", f"Service address {p['address']['single_line']}",
          street=p["address"]["street"], city=p["address"]["city"], state=p["address"]["state"],
          zip=p["address"]["zip"]),
        F("patient.payer", "payer", f"Payment source: {p['payer']['private_duty_care']}.",
          private_duty_care=p["payer"]["private_duty_care"], payer="Private pay (client)",
          billing_contact=leah["name"]),
        F("agency.juniper_lane", "agency", f"Agency {a['name']}, {a['address']}",
          name=a["name"], address=a["address"], phone=a["phone"], after_hours_on_call=a["after_hours_on_call"],
          license=a["license"], client_id=a["client_id"]),
        F("agency.service_terms", "service_terms", f"Live-in care {terms['rate_live_in']}",
          agreement_date=date, services=terms["services"], rate_live_in=terms["rate_live_in"],
          rate_hourly=terms["rate_hourly"], holiday_rate=terms["holiday_rate"], mileage=terms["mileage"],
          billing=terms["billing"], payer=terms["payer"], change_notice=terms["change_notice"],
          termination_notice=terms["termination_notice"], supervision=terms["supervision"],
          live_in_start=live_in_start),
        F("agency.interim_hourly_service", "service",
          "Interim hourly personal care visits Monday-Friday 09:00-13:00 from 11/18/2026 to 11/27/2026",
          schedule=interim["schedule"], start=interim["start"], end=interim["end"],
          no_visit="2026-11-26 (Thanksgiving)"),
        F("caregiver.duty_hours", "caregiver_schedule", f"On-duty hours {duty['summary']}",
          days=duty["days"], start=duty["start"], end=duty["end"], paid_hours_per_day=duty["paid_hours_per_day"]),
        F("caregiver.break", "caregiver_schedule", "Daily break Daily 2-hour break 14:30-16:30 while the Client rests (14:30-16:00)",
          start=brk["daily_break_start"], end=brk["daily_break_end"], paid=False),
        F("caregiver.sleep", "caregiver_schedule", f"Sleep period {sleep['summary']}",
          start=sleep["start"], end=sleep["end"], hours=sleep["hours"], interrupted_sleep_paid=True),
        F("caregiver.days_off", "caregiver_schedule", f"Days off {off['summary']}",
          days=off["days"], off_from="Saturday 07:00", off_until="Monday 07:00", hours=48),
        F("caregiver.weekend_relief", "caregiver_schedule",
          "Live-in weekend relief caregiver Saturday 07:00 to Monday 07:00, starting Saturday 12/05/2026",
          start_date=relief_start, coverage="Saturday 07:00 to Monday 07:00", on_duty="07:00-21:00",
          break_="14:30-16:30", sleep="22:00-06:00"),
        F("contact.leah_park", "contact",
          f"Billing contact {leah['name']} (daughter), {leah['phone_mobile']}, {leah['email']}",
          name=leah["name"], relationship="Daughter", phone=leah["phone_mobile"], email=leah["email"],
          role="authorized billing contact"),
        F("provider.care_manager_bellamy", "provider", f"Care manager {cm['name']}, {cm['phone']}, {cm['email']}",
          name=cm["name"], phone=cm["phone"], email=cm["email"], organization=cm["organization"]),
    ]
    dg.finalize(DOC_ID, path=path, title=pl["title"], category=pl["category"], document_date=date,
                author=f"{cm['name']} ({a['name']})", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
