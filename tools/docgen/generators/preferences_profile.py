"""preferences_profile: Juniper Lane Home Care (Synthetic) Client Preferences Profile ("About Me").

Person-centered profile completed by the RN care manager at the in-home assessment
(11/17/2026) with the client: what matters to her and how best to support her - name,
life story and people, daily routine with times, food likes/dislikes, personal care and
hygiene preferences, activities, comforts and distress triggers, choices/autonomy,
communication approach, home environment, signatures and a caregiver read-and-initial log.

Layout follows common person-centered "About Me" / one-page-profile practice (what people
appreciate, what is important to me, how best to support me), in the agency's own design.

SYNTHETIC DEMONSTRATION RECORD - every fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402

import _w5_common as w  # noqa: E402

DOC_ID = "preferences_profile"


def usd(s: str) -> str:
    """Reformat ISO dates inside canonical text as MM/DD/YYYY (formatting only)."""
    return re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda m: f"{m.group(2)}/{m.group(3)}/{m.group(1)}", s)


CATEGORY = "preferences"

ROUTINE_ORDER = [
    "routine.wake", "routine.morning_hygiene", "routine.breakfast", "routine.sunday_service",
    "routine.lunch", "routine.plant_time", "routine.afternoon_rest", "routine.afternoon_snack",
    "routine.supper", "routine.daughter_video_call", "routine.evening_snack",
    "routine.evening_wind_down", "routine.bedtime", "routine.night",
]
LIKES = ["food.oatmeal", "food.eggs", "food.greek_yogurt", "food.roast_chicken", "food.lentil_soup",
         "food.garden_vegetables", "food.apple_cheddar", "food.chamomile_tea", "food.coffee",
         "food.dark_chocolate"]
DISLIKES = ["food.dislike_liver", "food.dislike_okra", "food.dislike_spicy", "food.dislike_lamb",
            "food.dislike_canned_vegetables", "food.dislike_diet_soda"]


def main() -> int:
    c = dg.load_canonical()
    F = w.index_facts(c)
    plan = w.plan_entry(c, DOC_ID)
    date = plan["document_date"]
    pt = c["patient"]
    ag = c["agency"]
    fs = c["functional_status"]
    social = F["history.social"]
    leah, ruth, daniel = F["contact.leah_park"], F["contact.ruth_okafor"], F["contact.daniel_park"]
    path = dg.packet_path(plan["filename"])
    author = f"{plan['author_person']} - {plan['author_org']}"
    facts: list[dict] = []

    def add(fid: str, quote: str, **fields):
        facts.append(w.fact(fid, quote, **fields))

    def P(fid: str) -> dict:
        return F[fid]

    doc = dg.DocBuilder(
        path, title=plan["title"], author=author, document_date=date,
        subject="Client preferences profile - About Me (synthetic demonstration)",
        letterhead=w.juniper_letterhead(c),
        running_header=f"ELLISON, MAYA R.  |  Client ID {ag['client_id']}  |  Client Preferences Profile - About Me",
        footer_left="JLHC Form CS-120 Client Preferences Profile (Rev. 06/2026)  |  Keep in the client binder",
        base_font="Calibri", font_size=9.5)
    _heading = doc.heading

    def heading(text, level=1):
        if level == 1:
            doc.cond_page_break(110)
        return _heading(text, level)

    doc.heading = heading
    fb, fbb = dg.font("Calibri"), dg.font("Calibri-Bold")
    W = doc.width

    doc.title_block(
        "CLIENT PREFERENCES PROFILE",
        subtitle=("\"About Me\" - a person-centered profile of what matters to Maya and how best to support her. "
                  "Every caregiver reads this before the first shift and follows it every day."),
        meta=[("Completed", w.us(date)), ("Completed by", "M. Bellamy, RN"),
              ("Information from", "Maya (client) and Leah M. Park (daughter)"),
              ("Setting", "In-home assessment"), ("Next review", "12/10/2026 (RN visit)")])

    # ------------------------------------------------------------------ 1. about me
    doc.heading("1. About Me", 1)
    doc.label_values([
        ("Full name", pt["full_name"]), ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("Language", f"{pt['language']}; no interpreter needed"), ("Former work", pt["occupation"]),
        ("Faith", pt["religion"]), ("Pronouns", pt["pronouns"]),
    ], columns=2, label_width=78)
    add("patient.identity", f"Full name {pt['full_name']} Date of birth {pt['dob_display']} (age {pt['age']})",
        full_name=pt["full_name"], dob=pt["dob"], age=pt["age"], language=pt["language"],
        client_id=ag["client_id"])
    doc.label_values([("What I like to be called", P("pref.name")["summary_line"])], columns=1, label_width=120)
    add("pref.name", P("pref.name")["summary_line"], preferred_name=pt["preferred_name"],
        summary=P("pref.name")["summary_line"])

    doc.heading("What people appreciate about me", 3)
    doc.paragraph(
        "A retired school librarian who still reads every day, a keen indoor gardener and a family cook who "
        "keeps her own recipe box. Maya is organized, likes to know the plan for the day and wants to stay as "
        "independent as possible while her new knee heals.", style="body")

    # ------------------------------------------------------------------ 2. life and people
    doc.heading("2. My Life and the People Who Matter to Me", 1)
    ls = pt["living_situation"]
    doc.paragraph(
        f"Maya owns her {pt['address']['home_type'][0].lower()}{pt['address']['home_type'][1:].replace(' that she owns', '')} "
        f"at {pt['address']['street']}, Arlington. {ls['summary'].split('. ')[1]}. "
        f"She is {social['marital'][0].lower()}{social['marital'][1:]}. "
        "She had a right knee replacement on 11/10/2026 and is recovering at home on the first floor.")
    add("patient.living_situation", "Before surgery she lived alone and was fully independent.",
        lived_alone_before_surgery=ls["lived_alone_before_surgery"], home_type=pt["address"]["home_type"],
        pets=ls["pets"], daughter_stay="2026-11-12 to 2026-11-29", live_in_start="2026-11-30 07:00")
    rows = [
        [leah["name"], "Daughter; health care proxy agent", "Lives in Durham, NC; staying with Maya 11/12/2026 - 11/29/2026; weekly video call Wednesdays"],
        [daniel["name"], "Son-in-law; alternate health care proxy agent", "Durham, NC"],
        ["Grandchildren", "Family", "Their photos are one of Maya's favorite comforts"],
        [ruth["name"], "Neighbor (next door, 51 Quillfeather Lane)", "Keeps a spare key; visits on Thursdays"],
        ["Robert Ellison", "Late husband", "Died in 2022"],
    ]
    hdr = ["Person", "Who they are to me", "Notes"]
    doc.table(rows, header=hdr, font_size=8.5, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8.5, fbb, pad=10))
    doc.paragraph(
        f"From 11/30/2026 a live-in caregiver from {ag['name']} stays Monday 07:00 to Saturday 07:00 and a weekend relief "
        "caregiver Saturday 07:00 to Monday 07:00. Pets: none.", style="small")

    # ------------------------------------------------------------------ 3. routine
    doc.heading("3. My Daily Routine - and How to Help", 1)
    doc.paragraph("Times are Maya's usual times (24-hour clock). Keep to them; she likes to know what comes next.",
                  style="small")
    rows = []
    for fid in ROUTINE_ORDER:
        r = P(fid)
        if fid == "routine.night":
            t = "02:00-03:00"
        else:
            t = r["time"] + (f"-{r['end']}" if r.get("end") else "")
        text = r["summary_line"] + (" " + r["details"] if r.get("details") else "")
        rows.append([t, r["days"], text])
        add(fid, r["summary_line"], time=r["time"], end=r.get("end"), days=r["days"],
            summary=r["summary_line"], details=r.get("details"))
    hdr = ["Time", "Days", "My routine and how to help"]
    doc.table(rows, header=hdr, font_size=8.5, bold_first_col=True,
              col_widths=w.fit_col_widths(rows, hdr, W, fb, 8.5, fbb, pad=12))

    # ------------------------------------------------------------------ 4. food
    doc.heading("4. Food and Drink", 1)
    pea, shf = F["allergy.peanut"], F["allergy.shellfish"]
    doc.note(f"<b>FOOD ALLERGIES:</b> {dg.esc(pea['summary_line'])}; {dg.esc(shf['summary_line'])}. "
             "Every food choice below stays inside Maya's diet plan (consistent carbohydrate, sodium no more than "
             "2,000 mg a day, peanut-free, shellfish-free) - see the Individualized Plan of Care, Section 7.",
             tone="warning")
    doc.heading("Foods and drinks I enjoy", 3)
    rows = []
    for fid in LIKES:
        f = P(fid)
        rows.append([f["item"], f.get("notes", "")])
        add(fid, f["item"], preference=f["preference"], item=f["item"], notes=f.get("notes"))
    hdr = ["Food or drink", "When / how I like it"]
    doc.table(rows, header=hdr, font_size=8.5, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8.5, fbb, flex=(1,), pad=12))
    doc.heading("Foods and drinks I don't like - please don't serve", 3)
    cells = []
    for fid in DISLIKES:
        f = P(fid)
        note = f.get("notes")
        cells.append(f"{f['item']} ({note[0].lower()}{note[1:]})" if note else f["item"])
        add(fid, f["item"], preference=f["preference"], item=f["item"], notes=note)
    rows = [cells[i:i + 3] for i in range(0, len(cells), 3)]
    doc.table(rows, font_size=8.5, col_widths=[0.28, 0.44, 0.28], zebra=False)
    cp = P("food.cooking_participation")
    doc.heading("Cooking with me", 3)
    doc.bullets([
        f"{cp['item']}: {cp['notes'][0].lower()}{cp['notes'][1:]}.",
        P("pref.cooking")["summary_line"],
    ], style="body")
    add("food.cooking_participation", f"{cp['item']}: {cp['notes'][0].lower()}{cp['notes'][1:60]}",
        preference=cp["preference"], item=cp["item"], notes=cp["notes"])

    # ------------------------------------------------------------------ 5. personal care
    doc.heading("5. Personal Care, Hygiene and Dressing", 1)
    b, cl = P("pref.bathing"), P("pref.clothing")
    doc.bullets([
        f"<b>Bathing.</b> {dg.esc(b['summary_line'])} {dg.esc(b['details'])}",
        f"<b>Washing up.</b> {dg.esc(P('routine.morning_hygiene')['summary_line'])} "
        f"{dg.esc(P('routine.morning_hygiene')['details'])}",
        f"<b>Clothing.</b> {dg.esc(cl['summary_line'])} {dg.esc(cl['details'])}",
        "<b>Evening.</b> Nightclothes and bedside set-up between 20:15 and 21:00 (see routine above).",
    ], style="body")
    add("pref.bathing", b["summary_line"], summary=b["summary_line"], details=b["details"],
        days=["Tuesday", "Friday"])
    add("pref.clothing", cl["summary_line"], summary=cl["summary_line"], details=cl["details"])

    # ------------------------------------------------------------------ 6. enjoy
    doc.heading("6. What I Enjoy - Interests, Faith and Social Life", 1)
    g = P("pref.gardening")
    items = [
        ("pref.gardening", f"{g['summary_line']} {g['details']}"),
        ("pref.reading", P("pref.reading")["summary_line"]),
        ("pref.cooking", None),
        ("pref.music_tv", P("pref.music_tv")["summary_line"]),
        ("pref.faith", P("pref.faith")["summary_line"]),
        ("pref.visitors", P("pref.visitors")["summary_line"]),
    ]
    doc.bullets([t for _, t in items if t], style="body")
    for fid, _ in items:
        s = P(fid)["summary_line"]
        add(fid, s, summary=s, details=P(fid).get("details"))

    # ------------------------------------------------------------------ 7. comfort / distress
    doc.heading("7. What Comforts Me - and What Upsets Me", 1)
    com, dis = P("pref.comfort"), P("pref.distress")
    doc.note(dg.esc(com["summary_line"]), title="What comforts me", tone="info")
    doc.note(dg.esc(dis["summary_line"]) + "<br/><b>What helps:</b> " + dg.esc(dis["details"]),
             title="What upsets me", tone="warning")
    add("pref.comfort", com["summary_line"], summary=com["summary_line"])
    add("pref.distress", dis["summary_line"], summary=dis["summary_line"], details=dis["details"])

    # ------------------------------------------------------------------ 8. choices
    doc.heading("8. My Choices and Independence", 1)
    dm = P("pref.decision_making")
    doc.bullets([
        dm["summary_line"],
        usd(F["func.cognition"]["summary_line"]),
        "Offer choices and let Maya do what she can for herself; if she is tired, offer two choices rather than "
        "choosing for her.",
        F["task.mail"]["summary_line"],
        "Maya takes her own medicines from the weekly organizer filled by the home health nurse; caregivers remind, "
        "watch and record.",
        f"Health care proxy agent: {leah['name']} (acts only if Maya cannot make her own decisions).",
    ], style="body")
    add("pref.decision_making", dm["summary_line"], summary=dm["summary_line"])

    # ------------------------------------------------------------------ 9. communication
    doc.heading("9. How to Communicate With Me", 1)
    cm_ = P("pref.communication")
    doc.bullets([
        f"{cm_['summary_line']} {cm_['details']}",
        F["func.hearing"]["summary_line"],
        usd(F["func.vision"]["summary_line"]),
        F["func.communication"]["summary_line"],
    ], style="body")
    add("pref.communication", cm_["summary_line"], summary=cm_["summary_line"], details=cm_["details"])

    # ------------------------------------------------------------------ 10. home
    doc.heading("10. My Home and Comfort", 1)
    tmp, ph = P("pref.temperature"), P("pref.phone")
    doc.bullets([tmp["summary_line"], ph["summary_line"],
                 "Clutter on the floor worries her: keep walkways clear and put things back where she keeps them."],
                style="body")
    add("pref.temperature", tmp["summary_line"], summary=tmp["summary_line"], day_f=70, night_f=66)
    add("pref.phone", ph["summary_line"], summary=ph["summary_line"])

    # ------------------------------------------------------------------ signatures
    with doc.keep_together():
        doc.heading("11. Agreement and Review", 1)
        doc.paragraph("This profile was completed with Maya at her in-home assessment and reflects her own wishes. It is reviewed at every RN supervisory "
                      "visit and whenever Maya tells us something has changed.", style="small")
        doc.signature([
            {"label": "Client signature", "signature": "Maya R. Ellison", "name": "Maya R. Ellison",
             "date": w.us(date)},
            {"label": "RN care manager signature", "signature": "Monique Bellamy RN",
             "name": "Monique Bellamy, RN, Care Manager", "date": w.us(date)},
        ], columns=2)
        doc.heading("Caregivers: initial after reading this profile", 3)
        doc.table([["", "", "", ""], ["", "", "", ""], ["", "", "", ""]],
                  header=["Caregiver name", "Agency", "Initials", "Date read"],
                  col_widths=[0.34, 0.34, 0.14, 0.18], zebra=False,
                  extra_style=[("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white]),
                               ("TOPPADDING", (0, 1), (-1, -1), 8), ("BOTTOMPADDING", (0, 1), (-1, -1), 8)])

    doc.build()
    w.check_assigned(facts, plan["facts"], DOC_ID)
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=date,
                author=author, facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
