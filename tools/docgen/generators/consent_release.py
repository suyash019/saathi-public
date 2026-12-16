"""consent_release: Juniper Lane Home Care (Synthetic) consent and release forms (typed PDF).

Four agency forms signed at the in-home assessment on 2026-11-17: consent to services,
authorization to use and disclose health information (HIPAA-style, core elements of
45 CFR 164.508(c)), medication-reminder consent with pharmacy pickup authorization, and
transportation/escort plus photograph/communication consent.
Every patient fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
import _w6_common as w  # noqa: E402
from reportlab.platypus import Paragraph  # noqa: E402

DOC_ID = "consent_release"
CATEGORY = "consent"  # must match the canonical document plan


def main() -> int:
    c = w.canon()
    pl = w.plan(c, DOC_ID)
    p, a = c["patient"], c["agency"]
    terms = a["service_terms"]
    date = terms["agreement_date"]          # signed at the 2026-11-17 in-home assessment
    leah = w.by_id(c, "contact.leah_park")
    dan = w.by_id(c, "contact.daniel_park")
    pcp = w.by_id(c, "provider.pcp_lindqvist")
    ortho = w.by_id(c, "provider.ortho_feldhaus")
    hh = w.by_id(c, "provider.home_health_thistlewood")
    rx = w.by_id(c, "provider.pharmacy_cobblestone")
    cm = w.by_id(c, "provider.care_manager_bellamy")
    reminders = w.by_id(c, "care.medication_reminders")
    refills = w.by_id(c, "task.pharmacy_refills")
    escort = w.by_id(c, "care.appointment_escort")
    winter = w.by_id(c, "safety.winter")
    path = dg.packet_path(pl["filename"])

    lh = w.jlhc_letterhead(c, style="band", tagline="Private-duty home care  -  Client Forms")
    doc = dg.DocBuilder(
        path, title="Consent and Release Forms", author=f"{cm['name']}, {a['name']}",
        subject="Client consent, authorization and release forms (synthetic)", document_date=date,
        letterhead=lh, letterhead_pages="all", footer_left="JLHC Client Forms Packet CF-1 (Rev. 06/2026)",
        font_size=9, accent=w.JLHC_GREEN)
    client_sig = {"label": "Signature of client", "signature": p["full_name"],
                  "name": f"{p['full_name']} (Client)", "date": w.us(date)}
    witness_sig = {"label": "Witness (Agency representative)", "signature": cm["name"].split(",")[0],
                   "name": f"{cm['name']}, Care Manager", "date": w.us(date)}

    def client_box():
        w.kv_grid(doc, [
            ("Client name", p["full_name"], "Date of birth", p["dob_display"]),
            ("Address", p["address"]["single_line"], "Client ID", a["client_id"]),
        ], widths=(0.14, 0.44, 0.13, 0.29), font_size=8.6)
        doc.spacer(4)

    # ---------------- Form 1: consent to services ----------------
    w.form_title(doc, "CONSENT TO RECEIVE HOME CARE SERVICES", f"Form CF-1A  |  Date {w.us(date)}  |  Client ID {a['client_id']}")
    client_box()
    doc.paragraph(
        f"1. I consent to receive non-medical home care services from {a['name']} (the \"Agency\") as described in "
        f"my Client Service Agreement dated {w.us(date)} and my Care Plan: {terms['services'].lower()}.")
    doc.paragraph(
        "2. I understand that Agency caregivers are not nurses. They do not perform skilled nursing tasks, fill pill "
        "organizers, change doses or give injections (except my own epinephrine auto-injector in an emergency, per "
        "Agency policy). My skilled nursing and physical therapy are provided by my home health agency.")
    doc.paragraph(
        "3. I may refuse any task or service at any time, and I may withdraw this consent by telling the Agency. "
        "Refusing a service does not end my other services.")
    doc.paragraph(
        "4. In an emergency the caregiver will call 911 first and follow my medical orders (MOLST), then call the "
        f"Agency on-call line ({a['after_hours_on_call']}) and my emergency contact.")
    doc.paragraph(
        "5. I agree to tell the Agency about changes in my health, medicines, appointments or household that "
        "affect my care.")
    doc.heading("Acknowledgments", 3)
    doc.checkboxes([("Yes", True)], prompt="I received the Client Rights and Responsibilities and the grievance procedure",
                   font_size=8.5)
    doc.checkboxes([("Yes", True)], prompt="I received the Agency's Notice of Privacy Practices", font_size=8.5)
    doc.checkboxes([("Health care proxy", True), ("MOLST", True)],
                   prompt="Copies of advance directives given to the Agency for the client binder:", font_size=8.5)
    doc.paragraph("My signature below means that I have read this form, or it was read to me, and that my questions "
                  "were answered.", style="small")
    doc.signature([client_sig, witness_sig])

    # ---------------- Form 2: HIPAA-style authorization ----------------
    doc.page_break()
    w.form_title(doc, "AUTHORIZATION TO USE AND DISCLOSE HEALTH INFORMATION", f"Form CF-1B  |  Date {w.us(date)}  |  Client ID {a['client_id']}")
    client_box()
    doc.paragraph(
        f"I authorize {a['name']} to share my health information with the people and organizations listed below, "
        "and I authorize them to share my health information with the Agency, for the purpose stated in this form.")
    doc.heading("A. People and organizations", 3)
    st = doc.style("cell", fontSize=8.2, leading=10)
    sm = doc.style("cell", fontSize=6.8, leading=8.2, textColor=dg.to_color("#555555"))

    def who(name, sub=None):
        out = [Paragraph(dg.esc(name), st)]
        if sub:
            out.append(Paragraph(dg.esc(sub), sm))
        return out

    rows = [
        [who(leah["name"]), "Daughter; health care proxy agent", leah["phone_mobile"], leah["email"]],
        [who(dan["name"]), "Son-in-law; alternate proxy agent", dan["phone_mobile"], dan["email"]],
        [who(pcp["name"], pcp["organization"]), "Primary care physician", pcp["phone"], f"Fax {pcp['fax']}"],
        [who(ortho["name"], ortho["organization"]), "Orthopedic surgeon", ortho["phone"], f"Fax {ortho['fax']}"],
        [who(hh["name"], hh["address"]), "Home health agency (nursing and PT)", hh["phone"], f"Fax {hh['fax']}"],
        [who(rx["name"], rx["address"]), "Pharmacy", rx["phone"], f"Fax {rx['fax']}"],
    ]
    w.section_table(doc, rows, [0.32, 0.33, 0.13, 0.22],
                    header=["Name", "Relationship / role", "Phone", "Email / fax"], font_size=8.2, zebra=True)
    doc.heading("B. Information that may be shared", 3)
    doc.checkboxes([("Care Plan, daily care logs and visit notes", True), ("Medication list and reminder records", True),
                    ("Glucose and blood pressure logs", True), ("Falls, incidents and changes in condition", True),
                    ("Appointment schedules", True), ("Billing records (billing contact only)", True)],
                   font_size=8.3)
    doc.paragraph("Not authorized by this form: psychotherapy notes, HIV test results, substance use treatment records "
                  "or genetic testing (each requires a separate, specific authorization).", style="small")
    doc.heading("C. Purpose", 3)
    doc.paragraph("Coordination of my care, and keeping my family informed of any change in my care, at my request.")
    doc.heading("D. Expiration", 3)
    doc.paragraph("This authorization expires when my services with the Agency end, unless I revoke it sooner.")
    doc.heading("E. My rights", 3)
    w.bullets(doc, [
        "I may revoke this authorization at any time by writing to the Agency. Revoking it does not affect "
        "information already shared in reliance on it.",
        "The Agency will not condition my services on whether I sign this authorization.",
        "Information shared under this authorization may be re-disclosed by the person who receives it and may no "
        "longer be protected by federal privacy rules.",
        "I may see or get a copy of the information to be shared, and I am entitled to a copy of this form.",
    ], style="small")
    doc.signature([client_sig,
                   {"label": "Personal representative (if client cannot sign)", "signature": None,
                    "name": "Printed name / authority: ________________________", "date": None}])

    # ---------------- Form 3: medication reminders + pharmacy pickup ----------------
    doc.page_break()
    w.form_title(doc, "MEDICATION REMINDER CONSENT (SELF-ADMINISTRATION)", f"Form CF-1C  |  Date {w.us(date)}  |  Client ID {a['client_id']}")
    client_box()
    doc.paragraph(
        "I take my own medicines from my weekly pill organizer, which is filled by my home health nurse. I ask Agency "
        "caregivers to remind me at the scheduled times, watch me take my medicines and record each reminder.")
    doc.paragraph(f"<b>Reminder schedule:</b> {dg.esc(reminders['summary_line'])}")
    w.bullets(doc, [
        "For my as-needed oxycodone, the caregiver records the time and my pain score and checks the 6-hour "
        "interval and the 3-per-day limit.",
        "Aspirin stops after the evening dose on 12/15/2026.",
        "Missed or refused doses are reported to the care manager the same day.",
        "Caregivers do not fill my organizer, change doses or do my fingersticks, and do not give injections except my "
        "epinephrine auto-injector in an emergency.",
    ])
    doc.checkboxes([("Yes", True), ("No", False)], prompt="I am able to take my own medicines and ask for reminders only:",
                   font_size=8.6)
    doc.signature([client_sig, witness_sig])

    doc.heading("PHARMACY PICKUP AUTHORIZATION", 1)
    doc.paragraph(
        f"I authorize caregivers employed by {a['name']} to request refills and to pick up my prescriptions and "
        "over-the-counter supplies on my behalf at:")
    w.section_table(doc, [[f"{rx['name']}, {rx['address']}, {rx['phone']}"],
                          [f"Refill line {rx['refill_line']}  |  Pharmacy patient ID {p['other_identifiers']['pharmacy_patient_id']}  |  {rx['hours']}"]],
                    [1.0], font_size=8.4, grid="box", extra=[("BACKGROUND", (0, 0), (-1, -1), dg.to_color("#F4F7F5"))])
    doc.spacer(3)
    doc.paragraph(f"<b>Routine:</b> {dg.esc(refills['summary_line'])}")
    w.bullets(doc, [
        "The caregiver shows photo ID at pickup and checks each bag against my medication list, leaving new bottles "
        "for the nurse's Tuesday organizer fill.",
        "Oxycodone cannot be refilled; a new prescription must come from the surgeon's office.",
    ], style="small")
    doc.signature([client_sig, witness_sig])

    # ---------------- Form 4: transportation + photo/communication ----------------
    doc.page_break()
    w.form_title(doc, "TRANSPORTATION AND ESCORT CONSENT", f"Form CF-1D  |  Date {w.us(date)}  |  Client ID {a['client_id']}")
    client_box()
    doc.paragraph(
        "I consent to Agency caregivers driving me in the caregiver's own vehicle and accompanying me to medical "
        f"appointments, the laboratory and the pharmacy. Mileage is billed at {terms['mileage'].split(' when')[0]} "
        "as stated in my Client Service Agreement.")
    doc.paragraph("Caregivers drive and accompany me to appointments with my glucose and blood pressure log, my "
                  "medicine list and my epinephrine pouch.")
    w.bullets(doc, [
        "Caregivers who drive clients hold a valid driver's license and automobile insurance on file with the Agency.",
        "I use my walker for all walking, and the caregiver stands by on steps and curbs.",
        f"{winter['summary_line']}",
    ], style="small")
    doc.signature([client_sig, witness_sig])

    doc.heading("PHOTOGRAPH AND COMMUNICATION CONSENT", 1)
    doc.checkboxes([("Yes", True), ("No", False)],
                   prompt="Photographs for my care record only (for example, home safety or skin changes):", font_size=8.6)
    doc.checkboxes([("Yes", False), ("No", True)],
                   prompt="Photographs for Agency newsletters, websites or social media:", font_size=8.6)
    doc.checkboxes([("Phone", True), ("Email", True), ("Text message", False), ("Mail", True)],
                   prompt="The Agency may contact me and my billing contact by:", font_size=8.6)
    w.kv_grid(doc, [
        ("Client", f"{p['phone']['home']} (home), {p['phone']['mobile']} (mobile), {p['phone']['email']}"),
        ("Billing contact", f"{leah['name']}, {leah['phone_mobile']}, {leah['email']}"),
    ], widths=(0.16, 0.84, 0.0001, 0.0001), font_size=8.4)
    doc.paragraph("Email and voicemail messages are limited to scheduling, billing and general care updates; detailed "
                  "health information is shared by phone or in person. I want my daughter kept informed of any change "
                  "in my care.", style="small")
    doc.signature([client_sig, witness_sig])
    n = doc.build()
    print(f"built {path.name}: {n} pages")

    # ---------------- manifest facts ----------------
    F = dg.fact
    street, city = w.split_address(a["address"])
    facts = [
        F("patient.identity", "patient", f"Client name {p['full_name']} Date of birth {p['dob_display']}",
          name=p["full_name"], dob=p["dob"], client_id=a["client_id"]),
        F("patient.address", "patient", f"Address {p['address']['single_line']}",
          street=p["address"]["street"], city=p["address"]["city"], state=p["address"]["state"],
          zip=p["address"]["zip"]),
        F("agency.juniper_lane", "agency", f"{street}  |  {city}  |  Tel {a['phone']}  |  Fax {a['fax']}",
          name=a["name"], address=a["address"], phone=a["phone"], fax=a["fax"], email=a["email"]),
        F("contact.leah_park", "contact",
          f"{leah['name']} Daughter; health care proxy agent {leah['phone_mobile']} {leah['email']}",
          name=leah["name"], relationship="Daughter; health care proxy agent", phone=leah["phone_mobile"],
          email=leah["email"], authorized_to_receive_health_information=True),
        F("contact.daniel_park", "contact",
          f"{dan['name']} Son-in-law; alternate proxy agent {dan['phone_mobile']} {dan['email']}",
          name=dan["name"], relationship="Son-in-law; alternate proxy agent", phone=dan["phone_mobile"],
          email=dan["email"], authorized_to_receive_health_information=True),
        F("provider.pcp_lindqvist", "provider", f"{pcp['name']} Primary care physician {pcp['phone']} Fax {pcp['fax']}",
          name=pcp["name"], role="Primary care physician", organization=pcp["organization"], phone=pcp["phone"],
          fax=pcp["fax"]),
        F("provider.ortho_feldhaus", "provider", f"{ortho['name']} Orthopedic surgeon {ortho['phone']} Fax {ortho['fax']}",
          name=ortho["name"], role="Orthopedic surgeon", organization=ortho["organization"], phone=ortho["phone"],
          fax=ortho["fax"]),
        F("provider.home_health_thistlewood", "provider",
          f"{hh['name']} Home health agency (nursing and PT) {hh['phone']} Fax {hh['fax']}",
          name=hh["name"], role="Home health agency (skilled nursing and physical therapy)", phone=hh["phone"],
          fax=hh["fax"], address=hh["address"]),
        F("provider.pharmacy_cobblestone", "provider", f"{rx['name']}, {rx['address']}, {rx['phone']}",
          name=rx["name"], address=rx["address"], phone=rx["phone"], refill_line=rx["refill_line"],
          pickup_authorized_for="Juniper Lane caregivers"),
        F("care.medication_reminders", "care_task", f"Reminder schedule: {reminders['summary_line']}",
          times=reminders["times"], self_administered=True,
          meds_by_time={"07:30": ["glipizide"], "08:00": ["metformin", "aspirin", "acetaminophen", "lisinopril", "vitamin D3"],
                        "14:00": ["acetaminophen"], "18:00": ["metformin", "aspirin"],
                        "20:00": ["acetaminophen", "simvastatin", "senna-docusate"]}),
        F("task.pharmacy_refills", "household_task", f"Routine: {refills['summary_line']}",
          refill_line=rx["refill_line"], pickup_day="Thursday", request_when="7 days of medicine remain",
          pickup_authorization_signed=date),
        F("care.appointment_escort", "care_task",
          "Caregivers drive and accompany me to appointments with my glucose and blood pressure log, my medicine list and my epinephrine pouch.",
          task=escort["task"], bring=["glucose and blood pressure log", "medicine list", "epinephrine pouch"],
          vehicle="caregiver's own vehicle"),
    ]
    dg.finalize(DOC_ID, path=path, title=pl["title"], category=CATEGORY, document_date=date,
                author=f"{cm['name']} ({a['name']})", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
