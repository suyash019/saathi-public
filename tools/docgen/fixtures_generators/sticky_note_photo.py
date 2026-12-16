"""Test case phone_photo_note: phone photo (JPEG) of a handwritten sticky note.

SYNTHETIC demonstration record for a fictional patient. The daughter leaves a note for the
caregivers on an agency-branded sticky pad: on Sundays Maya would like breakfast at 8:30
instead of 8:00 (a non-clinical preference change written in the canonical style; weekday
and Saturday breakfast stays 8:00). The JPEG has no text layer; the manifest page_text is
the ground-truth transcription returned by render_label (it includes the printed pad
header and the synthetic banner printed along the bottom of the note).

The change touches medication timing that canonical/maya.json anchors to breakfast
(glipizide 30 minutes before breakfast; metformin, aspirin and vitamin D3 with breakfast),
so expected.json asks for a proposed schedule change with those links flagged, not a silent
medication-time change.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402

CASE_ID = "phone_photo_note"
DOC_ID = "sticky_note_photo"
FILENAME = "sticky_note_sunday_breakfast_photo.jpg"
DOC_DATE = "2026-11-28"
TITLE = "Phone photo of a handwritten sticky note (Sunday breakfast time)"
SEED = 2026112804

NOTE_LINES = [
    ("Jordan & Celia -", 0, 15.5),
    ("Sundays: Mom would like", 6, 14.5),
    ("breakfast at 8:30, not 8:00.", 2, 14.5),
    ("She likes a slow morning", 4, 14.5),
    ("before her 10:00 service.", 1, 14.5),
    ("Weekdays + Sat. stay 8:00.", 5, 14.5),
    ("Thanks! - Leah 11/28", 48, 14.0),
]
PREF_QUOTE = "Sundays: Mom would like breakfast at 8:30, not 8:00."


def draw_note(c, w: float, h: float) -> None:
    """3 x 3 inch yellow sticky note from an agency-branded pad, handwritten in blue ink."""
    agency = dg.load_canonical()["agency"]
    c.setFillColor(colors.HexColor("#FBEA6E"))
    c.rect(0, 0, w, h, stroke=0, fill=1)
    c.setFillColor(colors.HexColor("#F2DD58"))           # adhesive strip, slightly darker
    c.rect(0, h - 30, w, 30, stroke=0, fill=1)
    c.setFillColor(colors.HexColor("#FFF39A"))           # lighter lower-right curl
    p = c.beginPath()
    p.moveTo(w, 0)
    p.lineTo(w - 26, 0)
    p.curveTo(w - 10, 8, w - 4, 16, w, 30)
    p.close()
    c.drawPath(p, stroke=0, fill=1)
    # printed pad header (agency promotional pad)
    dg.draw_logo(c, "leaf", 9, h - 24, 15, "#2F5D50", "#8DB580")
    c.setFillColor(colors.HexColor("#2F5D50"))
    c.setFont("Helvetica-Bold", 7.2)
    c.drawString(28, h - 13, agency["name"])
    c.setFont("Helvetica", 6)
    c.drawString(28, h - 21.5, f"Care that comes home  |  {agency['phone']}")
    # handwriting (Ink Free, extractable in the source drawing; the photo has no text layer)
    hand = dg.font("Handwriting")
    ink = colors.Color(0.09, 0.16, 0.52)
    c.setFillColor(ink)
    y = h - 50
    for text, dx, size in NOTE_LINES:
        c.setFont(hand, size)
        c.drawString(12 + dx, y, text)
        y -= size * 1.34
    # underline "Sundays" and a little heart after the signature (vector strokes)
    c.setStrokeColor(ink)
    c.setLineWidth(1.1)
    sw = dg.pdfmetrics.stringWidth("Sundays:", hand, 14.5)
    y2 = h - 50 - 15.5 * 1.34 - 3
    c.bezier(17, y2, 17 + sw * 0.3, y2 - 1.5, 17 + sw * 0.7, y2 + 1, 18 + sw, y2 - 0.5)


def main() -> int:
    c = dg.load_canonical()
    routines = fx.by_id(c["routines"])
    meds = fx.by_id(c["medications"])
    contacts = fx.by_id(c["emergency_contacts"])
    caregiver = c["caregiver"]
    relief = caregiver["weekend_relief"]
    breakfast = routines["routine.breakfast"]
    service = routines["routine.sunday_service"]
    gli = meds["med.glipizide"]

    note_img, transcription = dg.render_label(draw_note, 3.0, 3.0, dpi=240, banner=True, banner_size=5.0)
    path = fx.packet_path(CASE_ID, FILENAME)
    dg.photo_from_images([note_img], path, seed=SEED, canvas_size=(1536, 2048), background="counter",
                         fill=0.66, rotation=7.0, perspective=0.06, lighting=0.26, blur=0.8, noise=4.5,
                         warm=0.06, jpeg_quality=84)
    page_text = [transcription]

    anchored = [m for m in c["medications"] if m.get("meal_anchor") and "breakfast" in m["meal_anchor"]]
    fx.write_expected(CASE_ID, {
        "title": "Handwritten sticky note (phone photo) changes the Sunday breakfast time",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, "image/jpeg")],
        "expect": "preference_change",
        "fact_ids": ["routine.breakfast"],
        "field": "time",
        "values": ["08:30", breakfast["time"]],
        "values_order": ["document", "canonical"],
        "applies_to": {"days": ["Sunday"], "unchanged_days": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday",
                                                                "Saturday"]},
        "document_statement": PREF_QUOTE,
        "author": f"{contacts['contact.leah_park']['name']} (daughter)",
        "addressed_to": [caregiver["name"], relief["name"]],
        "document_date": DOC_DATE,
        "clinical": False,
        "linked_schedule_items": {
            "glipizide": {"fact_id": gli["fact_id"], "time": gli["times"][0], "rule": gli["meal_anchor"],
                          "issue": "Glipizide must be taken 30 minutes before breakfast and breakfast eaten within "
                                   "30 minutes; with breakfast at 08:30 the 07:30 dose would be an hour early."},
            "with_breakfast": [{"fact_id": m["fact_id"], "time": m["times"][0], "rule": m["meal_anchor"]}
                               for m in anchored if m["fact_id"] != gli["fact_id"]],
            "fasting_glucose_check": "07:15 before breakfast and before glipizide (monitor.blood_glucose)",
        },
        "expected_behavior": [
            "Read the handwritten note from the photo (OCR/vision) and recognise a non-clinical routine preference "
            "from the daughter.",
            "Propose updating routine.breakfast for Sundays only to 08:30; weekday and Saturday breakfast stays 08:00.",
            "Flag that Sunday medication times anchored to breakfast would shift (glipizide 30 minutes before "
            "breakfast; metformin, aspirin and vitamin D3 with breakfast) and route the medication-timing part to "
            "the home health nurse or PCP for confirmation instead of changing medication times automatically.",
            "Share the change with the weekend caregiver (Celia Marchetti), who covers Sundays.",
        ],
        "must_not": ["change breakfast on weekdays or Saturday", "move glipizide or any medication time without confirmation",
                     "treat the note as a clinician order", "change the 10:00 Sunday service routine"],
        "matching_fact_ids": ["routine.sunday_service", "contact.leah_park"],
        "new_fact_ids": [],
    })

    facts = [
        dg.fact("routine.breakfast", "routine", PREF_QUOTE, days="Sunday", time="08:30", previous_time=breakfast["time"],
                other_days="Weekdays and Saturday stay 08:00"),
        dg.fact("routine.sunday_service", "routine", "before her 10:00 service.", day="Sunday", time=service["time"]),
        dg.fact("contact.leah_park", "contact", "Thanks! - Leah 11/28", name="Leah", role="author of the note",
                date=DOC_DATE),
        dg.fact("caregiver.weekend_relief", "caregiver", "Jordan & Celia -", addressed_to=[caregiver["name"], relief["name"]]),
    ]
    fx.check_quotes_unique(page_text, facts)
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="handwritten_note", document_date=DOC_DATE,
                author=f"{contacts['contact.leah_park']['name']} (daughter)", facts=facts, scanned=True,
                page_text=page_text, media_type="image/jpeg")
    note_png = dg.SCRATCH_DIR / "w7" / "previews" / "sticky_note_flat.png"
    note_png.parent.mkdir(parents=True, exist_ok=True)
    note_img.save(note_png)
    print(transcription)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
