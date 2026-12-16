"""pharmacy_labels: Phone photo of eight prescription bottles (JPEG, no text layer).

SYNTHETIC demonstration record for a fictional patient. Every label fact is read from
canonical/maya.json; nothing clinical is invented here.

What the photo shows: eight amber prescription vials from the patient's pharmacy lying on
a kitchen counter, labels facing up, in two columns of four (as photographed on
2026-11-27 per the canonical document plan). Each label follows the common US
community-pharmacy / USP <17> patient-centred order: pharmacy band, patient name, drug name
and strength, directions in large bold type, purpose ("For: ..."), then the dispensing block
(Rx number, fill date, pharmacist, quantity, days supply, refills, prescriber, reorder date).
Auxiliary warning stickers from the canonical "auxiliary_labels" list sit on the vial beside
the label. Every label carries the synthetic banner along its bottom edge.

Pipeline: each label and sticker is drawn with reportlab and rasterised (render_label, which
also returns the label's extracted text), pasted onto a drawn amber vial, wrapped around a
cylinder, arranged on a transparent sheet, then turned into a phone photo by
dg.photo_from_images (counter background, shadows, perspective, lighting, blur, noise).
page_text is the ground-truth transcription: the label texts in reading order (row by row,
left to right), each followed by the texts of that vial's stickers.
"""

from __future__ import annotations

import math
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image, ImageDraw, ImageFilter  # noqa: E402
from reportlab.graphics.barcode.code128 import Code128  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402

DOC_ID = "pharmacy_labels"
SEED = 6127
DPI = 300                         # label / sticker raster resolution
LABEL_IN = (3.4, 2.2)             # label size, inches (w, h)
STICKER_W_IN = 1.28
CANVAS = (3024, 4032)             # 12 MP portrait phone photo
VIAL_PX = 1290                    # vial width in the photo
PHOTO_TIME = "2026:11:27 10:18:42"
GREEN = "#2E5E4E"                 # pharmacy brand colour (same as the medication profile)
SCRATCH = dg.SCRATCH_DIR / "w2"

# Bottle order on the counter (row by row, left to right).
ORDER = ["med.metformin", "med.glipizide", "med.lisinopril", "med.simvastatin",
         "med.aspirin", "med.acetaminophen", "med.oxycodone", "med.senna_docusate"]

F: dict[str, str] = {}


def fonts() -> None:
    F["reg"] = dg.font("Arial", "Helvetica")
    F["bold"] = dg.font("Arial-Bold", "Helvetica-Bold")
    F["ital"] = dg.font("Arial-Italic", "Helvetica-Oblique")
    F["narrow_bold"] = dg.font("ArialNarrow-Bold", "Helvetica-Bold")


def sw(text: str, font: str, size: float) -> float:
    return pdfmetrics.stringWidth(text, font, size)


def fit(text: str, font: str, size: float, width: float, floor: float = 4.8) -> float:
    while size > floor and sw(text, font, size) > width:
        size -= 0.1
    return size


def us(iso: str | None) -> str:
    return dg.fmt_date(iso, "us") if iso else ""


def plan_entry(c: dict) -> dict:
    for d in c["documents"]:
        if d.get("doc_id") == DOC_ID:
            return d
    raise SystemExit(f"{DOC_ID}: not in the canonical document plan")


def by_id(items: list[dict]) -> dict[str, dict]:
    return {it["fact_id"]: it for it in items}


def initials(name: str) -> str:
    return "".join(p[0] for p in name.split(",")[0].split() if p[0].isalpha())


# --------------------------------------------------------------------------------------
# label text lines (shared by the drawing and the manifest so quotes always match)
# --------------------------------------------------------------------------------------

def label_lines(m: dict, ctx: dict) -> dict:
    pres = ctx["providers"][m["prescriber_fact_id"]]
    ph = ctx["pharmacy"]
    rx = m["rx_number"]                                  # "RX 7104882"
    refills = m["refills_remaining"]
    if refills == 0:
        if m.get("controlled_substance_schedule"):
            no_refill = "NO REFILLS - NEW PRESCRIPTION REQUIRED"
        else:
            no_refill = "NO REFILLS - PRESCRIBER AUTHORIZATION REQUIRED"
    else:
        no_refill = None
    return {
        "pharm_name": ph["name"],
        "pharm_addr": f"{ph['address']} | Tel {ph['phone']}",
        "patient": ctx["patient"]["full_name"].upper(),
        "drug": m["name"],
        "sig": m["sig"],
        "purpose": f"For: {m['purpose']}",
        "rx": rx,
        "schedule": m.get("controlled_substance_schedule"),
        "filled": f"Date filled: {us(m['last_fill_date'])}",
        "rph": f"RPh: {initials(ctx['rph'])}",
        "qty": f"Qty: {m['quantity_dispensed']}",
        "days": f"Days supply: {m['days_supply']}",
        "refills": f"Refills left: {refills}",
        "prescriber": f"Prescriber: {pres['name']}",
        "reorder": f"Reorder by: {us(m['next_refill_request_by'])}" if m["next_refill_request_by"] else None,
        "no_refill": no_refill,
    }


# --------------------------------------------------------------------------------------
# reportlab drawing: label and auxiliary stickers
# --------------------------------------------------------------------------------------

def draw_label(L: dict):
    def fn(c, w, h):
        x0, right = 7.0, w - 7.0
        tw = right - x0
        band = 21.0
        c.setFillColor(dg.to_color(GREEN))
        c.rect(0, h - band, w, band, stroke=0, fill=1)
        dg.draw_logo(c, "pill", 5.5, h - band + 3.5, 14, "#FFFFFF", "#9FD3B8")
        c.setFillColor(colors.white)
        c.setFont(F["bold"], fit(L["pharm_name"], F["bold"], 8.2, w - 30))
        c.drawString(24, h - 9.6, L["pharm_name"])
        c.setFont(F["reg"], fit(L["pharm_addr"], F["reg"], 5.7, w - 30))
        c.drawString(24, h - 17.2, L["pharm_addr"])

        # patient name with the Rx barcode on its right
        y = h - band - 12.0
        c.setFillColor(colors.black)
        c.setFont(F["bold"], 11)
        c.drawString(x0, y, L["patient"])
        digits = L["rx"].split()[-1]
        bc = Code128(digits, barHeight=12.5, barWidth=0.68, humanReadable=False, quiet=0)
        bc.drawOn(c, right - bc.width, y - 3.0)

        # drug name and strength
        y -= 12.0
        size = fit(L["drug"], F["bold"], 8.8, tw)
        c.setFont(F["bold"], size)
        c.drawString(x0, y, L["drug"])
        if L["schedule"]:
            # schedule mark is drawn as a box on the dispensing line, not here
            pass

        # directions: large bold, full width (nothing else on these lines)
        y -= 11.2
        c.setFont(F["bold"], 9.2)
        for line in simpleSplit(L["sig"], F["bold"], 9.2, tw):
            c.drawString(x0, y, line)
            y -= 10.6
        # purpose
        y += 10.6 - 10.2
        c.setFont(F["ital"], fit(L["purpose"], F["ital"], 6.8, tw))
        c.drawString(x0, y, L["purpose"])

        # dispensing block
        y -= 5.0
        c.setStrokeColor(dg.to_color("#7A7A7A"))
        c.setLineWidth(0.5)
        c.line(x0, y, right, y)
        lead = 8.0
        y -= lead
        c.setFont(F["bold"], 7.4)
        c.drawString(x0, y, L["rx"])
        xr = x0 + sw(L["rx"], F["bold"], 7.4) + 5
        if L["schedule"]:
            c.setFont(F["bold"], 6.6)
            sch = L["schedule"]
            bw = sw(sch, F["bold"], 6.6) + 4
            c.setStrokeColor(colors.black)
            c.setLineWidth(0.8)
            c.rect(xr, y - 2.0, bw, 8.6, stroke=1, fill=0)
            c.drawString(xr + 2, y, sch)
        c.setFont(F["reg"], 6.6)
        c.drawCentredString(x0 + tw * 0.58, y, L["filled"])
        c.drawRightString(right, y, L["rph"])
        y -= lead
        c.drawString(x0, y, L["qty"])
        c.drawCentredString(x0 + tw * 0.58, y, L["days"])
        c.drawRightString(right, y, L["refills"])
        y -= lead
        c.drawString(x0, y, L["prescriber"])
        if L["reorder"]:
            c.drawRightString(right, y, L["reorder"])
        if L["no_refill"]:
            y -= lead
            c.setFont(F["bold"], 6.4)
            c.drawString(x0, y, L["no_refill"])
        if y < 14:
            raise SystemExit(f"{DOC_ID}: label for {L['drug']} overflows into the banner")
    return fn


STICKERS = {
    # keyword: (background, text colour, icon)
    "TAKE WITH FOOD": ("#FFE45C", "#000000", "food"),
    "TAKE 30 MINUTES BEFORE": ("#A7E3A0", "#000000", "clock"),
    "LOW BLOOD SUGAR": ("#F7B2CB", "#000000", "warn"),
    "SALT SUBSTITUTES": ("#A9D6F5", "#000000", "salt"),
    "GRAPEFRUIT": ("#FFB25E", "#000000", "grapefruit"),
    "CRUSH OR CHEW": ("#E5483F", "#FFFFFF", "crush"),
    "CONTAINING ACETAMINOPHEN": ("#D2BCF2", "#000000", "warn"),
    "DROWSINESS": ("#FFF27A", "#000000", "eye"),
    "ALCOHOL": ("#7EC3F2", "#000000", "glass"),
    "FEDERAL LAW": ("#FFFFFF", "#B3141B", None),
}


def sticker_style(text: str) -> tuple[str, str, str | None]:
    for key, style in STICKERS.items():
        if key in text:
            return style
    return ("#FFFFFF", "#000000", "warn")


def draw_icon(c, kind: str, x: float, y: float, s: float, ink) -> None:
    """Simple vector pictograms (no text) inside an s x s box at (x, y)."""
    c.saveState()
    c.setStrokeColor(ink)
    c.setFillColor(ink)
    c.setLineWidth(s * 0.07)
    c.setLineCap(1)
    cx, cy = x + s / 2, y + s / 2

    def no_sign():
        c.setStrokeColor(colors.HexColor("#C0161D"))
        c.setLineWidth(s * 0.08)
        c.circle(cx, cy, s * 0.46, stroke=1, fill=0)
        c.line(cx - s * 0.32, cy + s * 0.32, cx + s * 0.32, cy - s * 0.32)

    if kind == "food":                      # fork and knife
        c.line(x + s * 0.33, y + s * 0.1, x + s * 0.33, y + s * 0.9)
        for dx in (-0.09, 0.0, 0.09):
            c.line(x + s * (0.33 + dx), y + s * 0.62, x + s * (0.33 + dx), y + s * 0.9)
        p = c.beginPath()
        p.moveTo(x + s * 0.66, y + s * 0.1)
        p.lineTo(x + s * 0.66, y + s * 0.9)
        p.curveTo(x + s * 0.82, y + s * 0.8, x + s * 0.82, y + s * 0.6, x + s * 0.68, y + s * 0.5)
        c.drawPath(p, stroke=1, fill=0)
    elif kind == "clock":
        c.circle(cx, cy, s * 0.42, stroke=1, fill=0)
        c.line(cx, cy, cx, cy + s * 0.3)
        c.line(cx, cy, cx + s * 0.22, cy - s * 0.08)
    elif kind == "warn":                    # exclamation mark in a triangle (shapes only)
        p = c.beginPath()
        p.moveTo(cx, y + s * 0.92)
        p.lineTo(x + s * 0.04, y + s * 0.1)
        p.lineTo(x + s * 0.96, y + s * 0.1)
        p.close()
        c.drawPath(p, stroke=1, fill=0)
        c.rect(cx - s * 0.04, y + s * 0.36, s * 0.08, s * 0.32, stroke=0, fill=1)
        c.circle(cx, y + s * 0.24, s * 0.05, stroke=0, fill=1)
    elif kind == "salt":
        c.roundRect(cx - s * 0.17, y + s * 0.16, s * 0.34, s * 0.5, s * 0.06, stroke=1, fill=0)
        c.roundRect(cx - s * 0.13, y + s * 0.66, s * 0.26, s * 0.12, s * 0.04, stroke=1, fill=0)
        for dx in (-0.06, 0.0, 0.06):
            c.circle(cx + s * dx, y + s * 0.86, s * 0.022, stroke=0, fill=1)
        no_sign()
    elif kind == "grapefruit":
        c.setFillColor(colors.HexColor("#F06A55"))
        c.circle(cx, cy, s * 0.3, stroke=0, fill=1)
        c.setStrokeColor(colors.HexColor("#FFE2C6"))
        c.setLineWidth(s * 0.03)
        for k in range(6):
            a = k * math.pi / 3
            c.line(cx, cy, cx + math.cos(a) * s * 0.28, cy + math.sin(a) * s * 0.28)
        no_sign()
    elif kind == "crush":                   # tablet with a cross through it
        c.setFillColor(colors.white)
        c.ellipse(cx - s * 0.36, cy - s * 0.2, cx + s * 0.36, cy + s * 0.2, stroke=0, fill=1)
        c.setStrokeColor(colors.HexColor("#E5483F"))
        c.line(cx - s * 0.36, cy, cx + s * 0.36, cy)
        c.setStrokeColor(colors.white)
        c.setLineWidth(s * 0.08)
        c.line(cx - s * 0.4, cy + s * 0.4, cx + s * 0.4, cy - s * 0.4)
        c.line(cx - s * 0.4, cy - s * 0.4, cx + s * 0.4, cy + s * 0.4)
    elif kind == "eye":
        p = c.beginPath()
        p.moveTo(x + s * 0.06, cy)
        p.curveTo(x + s * 0.3, cy + s * 0.32, x + s * 0.7, cy + s * 0.32, x + s * 0.94, cy)
        p.curveTo(x + s * 0.7, cy - s * 0.32, x + s * 0.3, cy - s * 0.32, x + s * 0.06, cy)
        c.drawPath(p, stroke=1, fill=0)
        c.circle(cx, cy, s * 0.12, stroke=0, fill=1)
        for dx in (-0.25, 0.0, 0.25):
            c.line(cx + s * dx, cy + s * 0.27, cx + s * dx * 1.3, cy + s * 0.4)
    elif kind == "glass":
        p = c.beginPath()
        p.moveTo(cx - s * 0.2, y + s * 0.88)
        p.lineTo(cx + s * 0.2, y + s * 0.88)
        p.curveTo(cx + s * 0.2, y + s * 0.6, cx + s * 0.1, y + s * 0.52, cx, y + s * 0.5)
        p.curveTo(cx - s * 0.1, y + s * 0.52, cx - s * 0.2, y + s * 0.6, cx - s * 0.2, y + s * 0.88)
        c.drawPath(p, stroke=1, fill=0)
        c.line(cx, y + s * 0.5, cx, y + s * 0.18)
        c.line(cx - s * 0.14, y + s * 0.16, cx + s * 0.14, y + s * 0.16)
        no_sign()
    c.restoreState()


def draw_sticker(text: str):
    bg, ink_hex, icon = sticker_style(text)
    ink = dg.to_color(ink_hex)

    def fn(c, w, h):
        c.setFillColor(dg.to_color(bg))
        c.rect(0, 0, w, h, stroke=0, fill=1)
        if icon is None:                      # text-only caution sticker with a red rule
            c.setStrokeColor(ink)
            c.setLineWidth(1.0)
            c.rect(2.2, 2.2, w - 4.4, h - 4.4, stroke=1, fill=0)
            tx, tw = 5.5, w - 11
        else:
            s = min(h - 8, 26)
            draw_icon(c, icon, 4, (h - s) / 2, s, ink)
            tx, tw = s + 8, w - s - 11
        size = 7.6 if icon else 6.0
        while True:
            lines = simpleSplit(text, F["narrow_bold"], size, tw)
            lead = size * 1.12
            if len(lines) * lead <= h - 7 or size <= 4.2:
                break
            size -= 0.1
        c.setFillColor(ink)
        c.setFont(F["narrow_bold"], size)
        y = h / 2 + (len(lines) * lead) / 2 - size * 0.86
        for line in lines:
            c.drawCentredString(tx + tw / 2, y, line)
            y -= lead
    return fn


def round_corners(img: Image.Image, radius: int) -> Image.Image:
    img = img.convert("RGBA")
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.width - 1, img.height - 1], radius=radius, fill=255)
    img.putalpha(mask)
    return img


# --------------------------------------------------------------------------------------
# vial
# --------------------------------------------------------------------------------------

def make_vial(label: Image.Image, stickers: list[Image.Image], rng: np.random.Generator) -> Image.Image:
    """Amber vial lying on its side (cap to the right), label up, stickers beside the label."""
    d = DPI
    body_h, cap_h = int(2.48 * d), int(2.62 * d)
    rim, zone, neck, cap_w = int(0.10 * d), int(1.36 * d), int(0.16 * d), int(0.56 * d)
    lw, lh = label.size
    W = rim + zone + lw + neck + cap_w
    H = cap_h
    top = (H - body_h) // 2
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))

    # amber body with a soft highlight band (the cylinder warp adds the edge shading)
    body = np.zeros((body_h, W - cap_w + 14, 4), np.float32)
    yy = np.linspace(0, 1, body_h)[:, None]
    amber = np.array([171, 88, 20], np.float32)
    hl = np.exp(-((yy - 0.27) / 0.06) ** 2) * 0.55 + np.exp(-((yy - 0.78) / 0.05) ** 2) * 0.18
    rgb = amber[None, None, :] * (0.92 + 0.08 * np.sin(yy * math.pi))[..., None] + hl[..., None] * np.array(
        [255 - 171, 205 - 88, 140 - 20], np.float32)[None, None, :]
    body[..., :3] = rgb
    body[..., 3] = 238
    body_img = Image.fromarray(np.clip(body, 0, 255).astype(np.uint8), "RGBA")
    bmask = Image.new("L", body_img.size, 0)
    ImageDraw.Draw(bmask).rounded_rectangle([0, 0, body_img.width - 1, body_h - 1], radius=int(0.2 * d), fill=238)
    body_img.putalpha(bmask)
    img.alpha_composite(body_img, (0, top))

    # neck threads between the label and the cap
    dr = ImageDraw.Draw(img)
    nx0 = rim + zone + lw
    for k in range(4):
        x = nx0 + 6 + k * (neck - 12) // 3
        dr.line([(x, top + 6), (x, top + body_h - 6)], fill=(122, 58, 10, 230), width=4)

    # white child-resistant cap with ridges
    cx0 = W - cap_w
    dr.rounded_rectangle([cx0, 0, W - 1, H - 1], radius=int(0.07 * d), fill=(238, 236, 230, 255),
                         outline=(196, 194, 188, 255), width=3)
    for x in range(cx0 + 22, W - 10, 11):
        dr.line([(x, int(H * 0.06)), (x, int(H * 0.94))], fill=(212, 210, 203, 255), width=4)
    dr.rectangle([cx0, 0, cx0 + 16, H - 1], fill=(225, 223, 216, 255))

    # label (rounded corners) and stickers
    img.alpha_composite(round_corners(label, 14), (rim + zone, (H - lh) // 2))
    if stickers:
        gap = 16
        total = sum(s.height for s in stickers) + gap * (len(stickers) - 1)
        y = (H - total) // 2
        for s in stickers:
            ang = float(rng.uniform(-1.4, 1.4))
            rot = round_corners(s, 10).rotate(ang, resample=Image.Resampling.BICUBIC, expand=True)
            x = rim + (zone - rot.width) // 2 + int(rng.integers(-8, 9))
            img.alpha_composite(rot, (x, y - (rot.height - s.height) // 2))
            y += s.height + gap

    # wrap around the cylinder (axis horizontal): warp the vertical direction
    warped = dg._cylinder_warp(img.rotate(90, expand=True), 0.6).rotate(-90, expand=True)
    # extra fall-off towards the top and bottom edges so the vial reads as round
    a = np.asarray(warped, np.float32)
    v = np.linspace(-1, 1, a.shape[0])[:, None, None]
    a[..., :3] *= 1.0 - 0.2 * np.abs(v) ** 4
    return Image.fromarray(a.clip(0, 255).astype(np.uint8), "RGBA")


def arrange(vials: list[Image.Image], rng: np.random.Generator) -> Image.Image:
    """Two columns of four on a transparent sheet the size of the photo."""
    Wc, Hc = CANVAS
    sheet = Image.new("RGBA", (Wc, Hc), (0, 0, 0, 0))
    scale = VIAL_PX / vials[0].width
    vh = int(vials[0].height * scale)
    gap_x = 90
    rows = math.ceil(len(vials) / 2)
    gap_y = 300
    total_h = rows * vh + (rows - 1) * gap_y
    y0 = (Hc - total_h) // 2 - 30
    x_cols = [(Wc - 2 * VIAL_PX - gap_x) // 2, (Wc - 2 * VIAL_PX - gap_x) // 2 + VIAL_PX + gap_x]
    boxes = []
    for i, v in enumerate(vials):
        r, col = divmod(i, 2)
        im = v.resize((VIAL_PX, vh), Image.Resampling.LANCZOS)
        ang = float(rng.uniform(-3.5, 3.5))
        rot = im.rotate(ang, resample=Image.Resampling.BICUBIC, expand=True)
        cx = x_cols[col] + VIAL_PX // 2 + int(rng.integers(-28, 29))
        cy = y0 + r * (vh + gap_y) + vh // 2 + int(rng.integers(-60, 61))
        x, y = cx - rot.width // 2, cy - rot.height // 2
        boxes.append((x, y, x + rot.width, y + rot.height))
        sheet.alpha_composite(rot, (x, y))
    margin = min(min(b[0], b[1], Wc - b[2], Hc - b[3]) for b in boxes)
    if margin < 120:
        raise SystemExit(f"{DOC_ID}: vials too close to the photo edge ({margin}px)")
    return sheet


def add_exif(path: Path, when: str) -> None:
    """Insert a minimal EXIF block (capture time, description) without re-encoding the JPEG."""
    ex = Image.Exif()
    ex[0x010E] = dg.BANNER_TEXT                      # ImageDescription
    ex[0x0131] = "docgen phone-photo simulation (synthetic)"  # Software
    ex[0x0132] = when                                # DateTime
    ex.get_ifd(0x8769)[0x9003] = when                # DateTimeOriginal
    payload = ex.tobytes()                           # b"Exif\0\0" + TIFF
    seg = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload
    data = path.read_bytes()
    if data[:2] != b"\xff\xd8":
        raise SystemExit(f"{DOC_ID}: not a JPEG")
    pos = 2
    if data[2:4] == b"\xff\xe0":                    # keep the JFIF APP0 segment first
        pos = 4 + struct.unpack(">H", data[4:6])[0]
    path.write_bytes(data[:pos] + seg + data[pos:])


# --------------------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------------------

def main() -> int:
    fonts()
    c = dg.load_canonical()
    plan = plan_entry(c)
    doc_date = plan["document_date"]
    meds = by_id(c["medications"])
    providers = by_id(c["providers"])
    pharmacy = providers["provider.pharmacy_cobblestone"]
    pt = c["patient"]
    ctx = {"providers": providers, "pharmacy": pharmacy, "patient": pt, "rph": plan["author_person"]}
    rng = np.random.default_rng(SEED)
    SCRATCH.mkdir(parents=True, exist_ok=True)

    vials, texts, lines_by_med = [], [], {}
    for fid in ORDER:
        m = meds[fid]
        L = label_lines(m, ctx)
        lines_by_med[fid] = L
        label_img, label_text = dg.render_label(draw_label(L), *LABEL_IN, dpi=DPI, banner=True, banner_size=5.2)
        sticker_imgs, sticker_texts = [], []
        for aux in m["auxiliary_labels"]:
            h_in = 0.6 if len(aux) < 40 else 0.74
            img, txt = dg.render_label(draw_sticker(aux), STICKER_W_IN, h_in, dpi=DPI, banner=False)
            sticker_imgs.append(img)
            sticker_texts.append(txt)
            if dg.normalize(txt) != dg.normalize(aux):
                raise SystemExit(f"{DOC_ID}: sticker text {txt!r} != {aux!r}")
        label_img.save(SCRATCH / f"label_{fid.split('.')[1]}.png")
        vials.append(make_vial(label_img, sticker_imgs, rng))
        texts.append("\n".join([label_text] + sticker_texts))

    sheet = arrange(vials, rng)
    path = dg.packet_path(plan["filename"])
    dg.photo_from_images([sheet], path, seed=SEED, canvas_size=CANVAS, background="counter", layout="row",
                         fill=1.0, rotation=0.0, perspective=0.025, curvature=0.0, lighting=0.24, blur=0.6,
                         noise=3.2, shadow=True, warm=0.05, jpeg_quality=85)
    add_exif(path, PHOTO_TIME)
    page_text = ["\n\n".join(texts)]

    # ----- facts ----------------------------------------------------------------------------
    first = lines_by_med[ORDER[0]]
    facts = [
        dg.fact("patient.identity", "patient", first["patient"], name=pt["full_name"]),
        dg.fact("provider.pharmacy_cobblestone", "provider", f"{first['pharm_name']} {first['pharm_addr']}",
                name=pharmacy["name"], address=pharmacy["address"], phone=pharmacy["phone"],
                pharmacist=plan["author_person"]),
    ]
    for pid in ("provider.pcp_lindqvist", "provider.ortho_feldhaus"):
        p = providers[pid]
        facts.append(dg.fact(pid, "provider", f"Prescriber: {p['name']}", name=p["name"], role="prescriber",
                             medications=[meds[f]["name"] for f in ORDER if meds[f]["prescriber_fact_id"] == pid]))
    for fid in ORDER:
        m, L = meds[fid], lines_by_med[fid]
        fields = {
            "name": m["name"], "strength": m["strength"], "dose": m["dose"], "form": m["form"],
            "route": m["route"], "frequency": m["frequency"], "sig": m["sig"], "purpose": m["purpose"],
            "rx_number": m["rx_number"], "fill_date": m["last_fill_date"], "quantity": m["quantity_dispensed"],
            "days_supply": m["days_supply"], "refills_remaining": m["refills_remaining"],
            "next_refill_request_by": m["next_refill_request_by"],
            "prescriber": providers[m["prescriber_fact_id"]]["name"], "pharmacy": pharmacy["name"],
            "auxiliary_labels": list(m["auxiliary_labels"]),
        }
        if m.get("controlled_substance_schedule"):
            fields["controlled_substance_schedule"] = m["controlled_substance_schedule"]
        if m["end_date"]:
            fields["end_date"] = m["end_date"]
        if m["prn"]:
            fields.update(prn=True, prn_min_interval_hours=m["prn_min_interval_hours"],
                          prn_max_doses_per_day=m["prn_max_doses_per_day"])
        facts.append(dg.fact(fid, "medication", f"{L['drug']} {L['sig']}", fields=fields))

    assigned, have = set(plan["facts"]), {f["fact_id"] for f in facts}
    if assigned != have:
        raise SystemExit(f"{DOC_ID}: fact mismatch, missing {sorted(assigned - have)}, extra {sorted(have - assigned)}")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=plan["category"], document_date=doc_date,
                author=f"{plan['author_person']}, {plan['author_org']}", facts=facts, scanned=True,
                page_text=page_text)
    print(f"{path.name}: {path.stat().st_size / 1e6:.2f} MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
