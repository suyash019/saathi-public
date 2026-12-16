"""Test case family_handover: "All About Me" page for Timmy Miller (fictional, 9).

SYNTHETIC demonstration record. The one-page care passport many families of disabled children keep:
how I communicate, what helps me, what upsets me, my medicine, safety rules and who to call. The
parent makes it once; Saathi reuses it for every handover. Facts come only from the case canonical.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _family as fam  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "timmy_about_me"
TEAL, TEAL_ACCENT = "#1F5F54", "#9CCFC2"


def main() -> int:
    c = fam.load()
    p = fam.plan(c, DOC_ID)
    pt = c["patient"]
    med = c["medications"][0]
    allergy = c["allergies"][0]
    prefs = fx.by_id(c["communication"])
    contacts = c["contacts"]
    provs = c["providers"]
    date = p["document_date"]

    path = fx.packet_path(fam.CASE_ID, p["filename"])
    lh = dg.Letterhead(org="Miller Family (Synthetic)", department="All about me  |  Please read before you look after me",
                       address_lines=[pt["address"]["single_line"]], phone=contacts[0]["phone"],
                       logo="leaf", color=TEAL, accent=TEAL_ACCENT, style="band")
    doc = dg.DocBuilder(path, title=p["title"], author=p["author_person"], document_date=date, letterhead=lh,
                        running_header=fam.header(c, f"Updated {fx.us(date)}"),
                        footer_left=f"All About Me - {pt['full_name']} - updated {fx.us(date)} by Mom and Dad",
                        base_font="Helvetica", font_size=9.6, accent=TEAL, margins=(50, 50, 48, 56))
    doc.title_block("ALL ABOUT ME: TIMMY", subtitle="Written by my parents with me. Please read this first.",
                    meta=[("Updated", fx.us(date)), ("Age", str(pt["age"]))])
    doc.label_values([
        ("Name", pt["full_name"]), ("Date of birth", f"{pt['dob_display']}"),
        ("Home", pt["address"]["single_line"]), ("School", pt["school"]),
        ("Languages", pt["language"]), ("Getting around", pt["mobility"]),
    ], columns=1, label_width=96)
    doc.paragraph(f"Diagnosis: {c['conditions'][0]['name']}", style="body_tight")

    doc.heading("How I communicate", 2)
    for k in ("pref.communication_yes_no", "pref.communication_talker", "pref.communication_choices"):
        doc.paragraph(dg.esc(prefs[k]["summary"]), style="body_tight", spaceAfter=2)
    doc.heading("What helps me", 2)
    doc.paragraph(dg.esc(prefs["pref.comfort_headphones"]["summary"]), style="body_tight", spaceAfter=2)
    doc.paragraph(dg.esc(f"Favourite food: {c['food'][0]['item']}."), style="body_tight", spaceAfter=2)
    doc.heading("What upsets me", 2)
    for k in ("pref.distress_noise", "pref.distress_tired"):
        doc.paragraph(dg.esc(prefs[k]["summary"]), style="body_tight", spaceAfter=2)

    doc.heading("Medicine and allergies", 2)
    doc.paragraph(dg.esc(f"{med['name']}: {med['sig']}."), style="body_tight", spaceAfter=1)
    doc.paragraph(dg.esc(med["note"]), style="small")
    doc.paragraph(dg.esc(f"Allergy: {allergy['summary_line']}"), style="body_tight")
    doc.note("<br/>".join(dg.esc(s["summary"]) for s in c["safety"]), title="Safety", tone="warning")

    doc.heading("Who to call", 2)
    doc.table([[x["name"], x["relationship"], x["phone"]] for x in contacts],
              header=["Name", "Who", "Phone"], col_widths=[0.3, 0.45, 0.25], font_size=8.8)
    doc.table([[x["name"], x["role"], x["phone"]] for x in provs],
              header=["Name", "Role", "Phone"], col_widths=[0.38, 0.4, 0.22], font_size=8.8)
    pages = doc.build()

    fam.write_expected(c)
    facts = [
        dg.fact("patient.identity", "patient", pt["full_name"], name=pt["full_name"], dob=pt["dob"], preferred_name=pt["preferred_name"], pronouns=pt["pronouns"]),
        dg.fact("patient.address", "patient", pt["address"]["single_line"], address=pt["address"]["single_line"]),
        dg.fact("condition.cerebral_palsy", "condition", c["conditions"][0]["name"], name=c["conditions"][0]["name"]),
        dg.fact("allergy.kiwi", "allergy", f"Allergy: {allergy['summary_line']}", allergen=allergy["allergen"], reaction=allergy["reaction"], severity=allergy["severity"]),
        dg.fact("med.baclofen", "medication", f"{med['name']}: {med['sig']}.", name=med["name"], dose=med["dose"], frequency=med["frequency"],
                times=med["times"], food_instructions=med["food_instructions"], prescriber=med["prescriber"], prn=False),
        dg.fact("food.mango", "food_preference", c["food"][0]["item"], kind="like", item=c["food"][0]["item"]),
    ]
    for k, v in prefs.items():
        facts.append(dg.fact(k, "preference", v["summary"], category=v["category"], summary=v["summary"]))
    for s in c["safety"]:
        facts.append(dg.fact(s["fact_id"], "safety", s["summary"], summary=s["summary"]))
    for x in contacts:
        facts.append(dg.fact(x["fact_id"], "contact", x["name"], name=x["name"], relationship=x["relationship"], phone=x["phone"], priority=x["priority"]))
    for x in provs:
        facts.append(dg.fact(x["fact_id"], "provider", x["name"], name=x["name"], role=x["role"], organization=x["organization"], phone=x["phone"]))
    fam.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
