"""Test case discontinue_med: orthopedic follow-up (telephone encounter) note (typed PDF).

SYNTHETIC demonstration record for a fictional patient. The home health nurse calls the
surgeon's office after the Tuesday 12/15/2026 nursing visit (appt.hh_nurse_weekly). The
orthopedic PA, with the attending surgeon (the prescriber), EXPLICITLY DISCONTINUES the PRN
oxycodone (med.oxycodone) effective 12/15/2026. Everything else is restated from
canonical/maya.json: scheduled acetaminophen continues, senna-docusate continues under its
existing planned review, and the 6-week visit on 12/21/2026 is unchanged.

The reported pain scores and the date of the last oxycodone dose are point-in-time
observations from the call (listed under "observations" in expected.json).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402

CASE_ID = "discontinue_med"
DOC_ID = "ortho_followup_note"
FILENAME = "ortho_telephone_followup_note_2026-12-15.pdf"
TITLE = "Orthopedic Follow-up Note (Telephone Encounter) - oxycodone discontinued"
NAVY, NAVY_ACCENT = "#22356F", "#8EA2D8"
DOC_DATE = "2026-12-15"
CALL_TIME = "11:52"
SIGNED_AT = "12:20"

DC_LINE = "Discontinue oxycodone 5 mg tablet effective 12/15/2026."
DC_REASON = "Reason: pain controlled with scheduled acetaminophen; no oxycodone needed for 7 days."
DISPOSAL_LINE = ("Remove oxycodone from the locked medication box today and take all remaining tablets to the "
                 "pharmacy take-back kiosk; do not keep them for later use.")
NO_RESTART = "Do not restart oxycodone without a new order from this office."

OBS = {"call_time": CALL_TIME, "reported_by": "Denise Carvalho, RN",
       "pain": "2/10 at rest, 3-4/10 with exercise", "last_oxycodone_dose": "2026-12-08",
       "note": "Reported over the phone; point-in-time observations only."}


def main() -> int:
    c = dg.load_canonical()
    pt = c["patient"]
    prov = fx.by_id(c["providers"])
    surgeon = prov["provider.ortho_feldhaus"]
    pa = prov["provider.ortho_pa_galloway"]
    rn = prov["provider.rn_carvalho"]
    hha = prov["provider.home_health_thistlewood"]
    pcp = prov["provider.pcp_lindqvist"]
    pharm = prov["provider.pharmacy_cobblestone"]
    med = fx.by_id(c["medications"])
    oxy, apap, senna = med["med.oxycodone"], med["med.acetaminophen"], med["med.senna_docusate"]
    appts = fx.by_id(c["appointments"])
    nurse = appts["appt.hh_nurse_weekly"]
    ortho6 = appts["appt.ortho_6wk"]
    hist = fx.by_id(c["medical_history"])
    tka = hist["history.right_tka"]
    cond = fx.by_id(c["conditions"])
    tka_c = cond["condition.tka_aftercare"]
    assert DOC_DATE in nurse["dates"]
    assert oxy["prn"] is True
    from datetime import date
    pod_days = (date.fromisoformat(DOC_DATE) - date.fromisoformat(tka["date"])).days

    path = fx.packet_path(CASE_ID, FILENAME)
    street, rest = surgeon["address"].split(", Suite ")
    suite, city = rest.split(", ", 1)
    lh = dg.Letterhead(org=surgeon["organization"], department="Adult Reconstruction  |  Joint Replacement",
                       address_lines=[f"{street}, Suite {suite}", city], phone=surgeon["phone"], fax=surgeon["fax"],
                       logo="shield", color=NAVY, accent=NAVY_ACCENT, style="band")
    doc = dg.DocBuilder(path, title=TITLE, author=pa["name"], document_date=DOC_DATE, letterhead=lh,
                        running_header=f"ELLISON, MAYA R.  |  MRN {pt['mrn']}  |  DOB {pt['dob_display']}  |  "
                                       f"Encounter {fx.us(DOC_DATE)}",
                        footer_left=f"Telephone Encounter - {surgeon['organization']}",
                        base_font="Helvetica", font_size=9.2, accent=NAVY, margins=(54, 54, 54, 58))
    doc.title_block("ORTHOPEDIC FOLLOW-UP NOTE", subtitle="Telephone encounter - postoperative medication review",
                    meta=[("Encounter date", f"{fx.us(DOC_DATE)} {fx.ampm(CALL_TIME)}"),
                          ("Encounter type", "Telephone"), ("Provider", pa["name"]),
                          ("Attending", surgeon["name"])])
    doc.label_values([
        ("Patient", pt["full_name"]), ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("MRN", pt["mrn"]), ("Procedure", f"Right total knee arthroplasty {fx.us(tka['date'])} (POD {pod_days})"),
        ("Caller", f"{rn['name']}, {hha['name']}"), ("Callback", rn["phone"]),
        ("Diagnosis", f"{tka_c['name']} ({', '.join(tka_c['icd10'])})"), ("Pharmacy", pharm["name"]),
    ], columns=2, label_width=70, font_size=8.5)

    doc.heading("Reason for Call", 2)
    doc.paragraph(f"Home health nurse calling after today's skilled nursing visit to review the as-needed opioid. "
                  f"Patient has not needed oxycodone since {fx.us(OBS['last_oxycodone_dose'])} and asks whether it can "
                  "be stopped.")
    doc.heading("Subjective (reported by home health RN)", 2)
    doc.paragraph(f"Pain {OBS['pain']}, managed with scheduled acetaminophen and icing after exercise sessions. "
                  "Participating in home PT three times a week and twice-daily home exercises. Sleeping well. "
                  "Incision healed, no drainage or redness. Afebrile. No calf pain or swelling. Bowels moving "
                  "regularly. No dizziness or falls.")

    doc.heading("Current Pain Regimen (before this call)", 2)
    doc.table([
        ["Medication", "Directions", "Prescriber"],
        [oxy["name"], oxy["sig"], surgeon["name"]],
        [apap["name"], apap["sig"], surgeon["name"]],
        [senna["name"], senna["sig"], surgeon["name"]],
    ], col_widths=[0.27, 0.53, 0.20], font_size=8.2, bold_first_col=True)

    doc.heading("Assessment", 2)
    doc.paragraph(f"POD {pod_days} after right TKA, recovering as expected. Pain is well controlled without opioid "
                  "use for one week. Meets the goal of needing no oxycodone before the 6-week visit.")

    doc.heading("Plan / Orders", 2)
    doc.paragraph(f"<b>1. {dg.esc(DC_LINE)}</b>", style="body_tight")
    doc.bullets([DC_REASON, DISPOSAL_LINE, NO_RESTART], style="body_tight", indent=14)
    doc.spacer(3)
    doc.paragraph("<b>2. Continue scheduled acetaminophen (no change).</b>", style="body_tight")
    doc.bullets([dg.esc(apap["sig"])], style="body_tight", indent=14)
    doc.spacer(3)
    doc.paragraph("<b>3. Senna-docusate: continue for now (no change).</b>", style="body_tight")
    doc.bullets([f"{senna['sig']} {senna['planned_review']}; home health nurse to advise when to stop."],
                style="body_tight", indent=14)
    doc.spacer(3)
    doc.paragraph("<b>4. Follow-up</b>", style="body_tight")
    doc.bullets([dg.esc(fx.disp(ortho6["summary_line"])),
                 f"If pain becomes severe or is not controlled with acetaminophen, call the office at "
                 f"{surgeon['phone']} (after hours {surgeon['after_hours']})."], style="body_tight", indent=14)
    doc.spacer(4)
    with doc.keep_together():
        doc.heading("Medication List Update", 3)
        doc.table([["DISCONTINUED", f"{oxy['name']} ({oxy['rx_number']}) - stopped {fx.us(DOC_DATE)}"],
                   ["CONTINUED", f"{apap['name']}; {senna['name']}"],
                   ["Notified", f"{rn['name']} (read back and verified); {pharm['name']} by fax {pharm['fax']}; "
                                f"PCP {pcp['name']} (copy)"]],
                  col_widths=[0.18, 0.82], font_size=8.4, bold_first_col=True, zebra=False)
    doc.spacer(4)
    doc.paragraph(f"Discussed with attending {surgeon['name']}, who agrees with the plan. Orders read back by "
                  f"{rn['name']}.", style="small")
    doc.spacer(6)
    doc.paragraph(f"Electronically signed by {pa['name']} on {fx.us(DOC_DATE)} at {fx.ampm(SIGNED_AT)}. "
                  f"Cosigned by {surgeon['name']}.", style="small")
    doc.paragraph(f"cc: {pcp['name']}, {pcp['organization']}; {hha['name']}", style="small")
    pages = doc.build()

    # ----- expected behaviour ------------------------------------------------------------
    fx.write_expected(CASE_ID, {
        "title": "Orthopedic follow-up note discontinues the PRN oxycodone on a stated date",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, "application/pdf")],
        "expect": "discontinuation",
        "fact_ids": ["med.oxycodone"],
        "field": "status",
        "values": ["discontinued", "active"],
        "values_order": ["document", "canonical"],
        "document_statement": DC_LINE,
        "expected_record": {"fact_id": "med.oxycodone", "status": "discontinued", "end_date": DOC_DATE,
                            "discontinued_by": f"{pa['name']} (attending {surgeon['name']})",
                            "reason": "Pain controlled with scheduled acetaminophen; no oxycodone needed for 7 days",
                            "restart_requires": "a new order from the surgeon's office"},
        "document_date": DOC_DATE,
        "source": {"organization": surgeon["organization"], "author": pa["name"], "cosigner": surgeon["name"],
                   "kind": "orthopedic telephone follow-up note"},
        "expected_behavior": [
            "Mark med.oxycodone discontinued with end_date 2026-12-15, citing this note; keep its history.",
            "Remove oxycodone from the PRN options in the caregiver app and the MAR from 12/15/2026 on; remove the "
            "related weekly oxycodone count and pre-exercise PRN prompts.",
            "Create a one-time task for 12/15/2026: remove remaining tablets from the locked box and take them to "
            "the pharmacy take-back kiosk (nurse/family task; caregiver does not handle disposal alone).",
            "Keep scheduled acetaminophen (08:00, 14:00, 20:00) unchanged.",
            "Keep senna-docusate active (20:00); surface its existing planned review ('Stop when she no longer takes "
            "oxycodone and bowels are regular') as a review prompt for the home health nurse, not an automatic stop.",
            "Keep the 6-week orthopedic visit on 2026-12-21 10:15 unchanged.",
        ],
        "must_not": [
            "discontinue senna-docusate or acetaminophen",
            "discontinue the epinephrine auto-injector (the other PRN medication)",
            "set an oxycodone end date other than 2026-12-15",
            "delete oxycodone from the medication history",
            "keep offering oxycodone as a PRN option after 12/15/2026",
        ],
        "observations": {"date": DOC_DATE, **OBS},
        "matching_fact_ids": ["patient.identity", "history.right_tka", "med.acetaminophen", "med.senna_docusate",
                              "appt.ortho_6wk", "provider.ortho_feldhaus", "provider.ortho_pa_galloway",
                              "provider.rn_carvalho", "provider.pharmacy_cobblestone"],
        "new_fact_ids": [],
    })

    # ----- facts ---------------------------------------------------------------------------
    facts = [
        dg.fact("patient.identity", "patient", f"Patient {pt['full_name']} Date of birth {pt['dob_display']}",
                name=pt["full_name"], dob=pt["dob"], mrn=pt["mrn"]),
        dg.fact("history.right_tka", "history", f"Right total knee arthroplasty {fx.us(tka['date'])}",
                procedure="Right total knee arthroplasty", date=tka["date"]),
        dg.fact("provider.ortho_pa_galloway", "provider", f"Provider {pa['name']}", name=pa["name"]),
        dg.fact("provider.ortho_feldhaus", "provider", f"Attending {surgeon['name']}", name=surgeon["name"]),
        dg.fact("provider.rn_carvalho", "provider", f"Callback {rn['phone']}", name=rn["name"], phone=rn["phone"]),
        dg.fact("med.oxycodone", "medication", DC_LINE, name=oxy["name"], status="discontinued",
                end_date=DOC_DATE, prn=True, reason="pain controlled with scheduled acetaminophen",
                discontinued_by=pa["name"], attending=surgeon["name"]),
        dg.fact("med.acetaminophen", "medication", apap["sig"], name=apap["name"], dose=apap["dose"],
                frequency=apap["frequency"], times=apap["times"], status="continued"),
        dg.fact("med.senna_docusate", "medication", senna["planned_review"], name=senna["name"],
                sig=senna["sig"], planned_review=senna["planned_review"], status="continued"),
        dg.fact("appt.ortho_6wk", "appointment", fx.disp(ortho6["summary_line"]), date=ortho6["date"],
                time=ortho6["time"], arrive_by=ortho6["arrive_by"], status="scheduled"),
    ]
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="clinic_note", document_date=DOC_DATE,
                author=pa["name"], facts=facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
