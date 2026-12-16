import json, re, sys, datetime as dt

path = sys.argv[1]
raw = open(path, encoding="utf-8").read()
p = json.loads(raw)
errors, warns = [], []

EXPECTED_TOP = ["meta", "patient", "caregiver", "agency", "conditions", "medical_history", "allergies", "dietary_restrictions",
                "food_preferences", "medications", "monitoring", "pt_plan", "pt_exercises", "functional_status", "appointments",
                "emergency_contacts", "providers", "care_goals", "safety_precautions", "routines", "preferences", "household_tasks",
                "recurring_care_requirements", "advance_directives", "documents"]
if list(p.keys()) != EXPECTED_TOP:
    errors.append(f"top-level keys mismatch: {list(p.keys())}")

# collect fact ids
facts = {}
def walk(o, where):
    if isinstance(o, dict):
        if "fact_id" in o:
            fid = o["fact_id"]
            if fid in facts:
                errors.append(f"duplicate fact_id {fid}")
            facts[fid] = where
            if not re.fullmatch(r"[a-z]+\.[a-z0-9_]+", fid):
                errors.append(f"bad fact_id format {fid}")
        for k, v in o.items():
            walk(v, where + "." + k)
    elif isinstance(o, list):
        for i, v in enumerate(o):
            walk(v, f"{where}[{i}]")
for k in EXPECTED_TOP:
    if k != "documents":
        walk(p[k], k)
print("fact count:", len(facts))

# referenced ids
def refs(o):
    if isinstance(o, dict):
        for k, v in o.items():
            if k.endswith("_fact_id") and isinstance(v, str):
                yield v
            elif k.endswith("_fact_ids") and isinstance(v, list):
                yield from v
            else:
                yield from refs(v)
    elif isinstance(o, list):
        for v in o:
            yield from refs(v)
for k in EXPECTED_TOP:
    if k == "documents":
        continue
    for r in refs(p[k]):
        if r not in facts:
            errors.append(f"dangling reference {r} in {k}")

# documents
spec = {"discharge_summary": "01_hospital_discharge_summary.pdf", "home_health_485": "02_cms485_home_health_plan_of_care.pdf",
        "appointment_letter": "03_upcoming_appointments_scanned.pdf", "medication_profile": "04_medication_profile.pdf",
        "mar_december": "05_medication_administration_record_dec2026.pdf", "pharmacy_labels": "06_pharmacy_labels_photo.jpg",
        "pt_home_exercise_program": "07_pt_home_exercise_program.pdf", "dietitian_plan": "08_dietitian_nutrition_plan.pdf",
        "home_safety_assessment": "09_home_safety_assessment.pdf", "client_intake": "10_client_intake_form.pdf",
        "needs_assessment": "11_initial_needs_assessment.pdf", "adl_iadl_assessment": "12_adl_iadl_assessment_katz_lawton.pdf",
        "emergency_info": "13_emergency_information_sheet.pdf", "plan_of_care": "14_individualized_plan_of_care.pdf",
        "assignment_sheet": "15_caregiver_assignment_sheet.pdf", "preferences_profile": "16_client_preferences_profile.pdf",
        "cdc_complete_care_plan": "17_cdc_complete_care_plan.pdf", "service_agreement": "18_client_service_agreement.pdf",
        "consent_release": "19_consent_and_release_forms.pdf", "advance_directive": "20_health_care_proxy_and_molst.pdf",
        "shift_notes": "21_previous_shift_notes_scanned.pdf", "daily_care_log_template": "22_daily_care_log_template.pdf",
        "incident_report_form": "23_incident_report_form.pdf"}
docs = p["documents"]
got = {d["doc_id"]: d["filename"] for d in docs}
if got != spec:
    errors.append(f"document plan mismatch: {set(spec.items()) ^ set(got.items())}")
scanned_expected = {"appointment_letter", "pharmacy_labels", "shift_notes"}
used = {}
for d in docs:
    for key in ["doc_id", "filename", "title", "category", "document_date", "author_org", "author_person", "scanned", "media_type", "official_form", "facts"]:
        if key not in d:
            errors.append(f"{d.get('doc_id')} missing {key}")
    if d["scanned"] != (d["doc_id"] in scanned_expected):
        errors.append(f"{d['doc_id']} scanned flag wrong")
    if d["doc_id"] == "pharmacy_labels" and d["media_type"] != "image/jpeg":
        errors.append("pharmacy_labels media type")
    dd = dt.date.fromisoformat(d["document_date"])
    if not (dt.date(2026, 11, 10) <= dd <= dt.date(2026, 11, 27)):
        errors.append(f"{d['doc_id']} date out of range {dd}")
    if len(set(d["facts"])) != len(d["facts"]):
        dup = [x for x in d["facts"] if d["facts"].count(x) > 1]
        errors.append(f"{d['doc_id']} duplicate facts {set(dup)}")
    for f in d["facts"]:
        if f not in facts:
            errors.append(f"{d['doc_id']} references unknown fact {f}")
        used.setdefault(f, []).append(d["doc_id"])

text_pdf_docs = {d["doc_id"] for d in docs if not d["scanned"] and d["media_type"] == "application/pdf"}
critical = [f for f in facts if f.split(".")[0] in ("med", "allergy", "diet", "appt") or (f.startswith("pt.") and any(e["fact_id"] == f for e in p["pt_exercises"]))]
for f in critical:
    if not any(doc_id in text_pdf_docs for doc_id in used.get(f, [])):
        errors.append(f"safety-critical fact {f} not in any text PDF")
unused = [f for f in facts if f not in used]
print("facts not assigned to any document:", unused)

# medication field contract
MED_FIELDS = ["fact_id", "name", "generic_name", "brand_name", "strength", "dose", "form", "route", "frequency", "times", "meal_anchor",
              "purpose", "prescriber_fact_id", "start_date", "end_date", "quantity_dispensed", "days_supply", "refills_remaining",
              "pharmacy_fact_id", "prn", "prn_indication", "prn_min_interval_hours", "prn_max_doses_per_day", "max_daily_dose",
              "food_instructions", "special_instructions", "sig"]
for m in p["medications"]:
    for k in MED_FIELDS:
        if k not in m:
            errors.append(f"{m['fact_id']} missing {k}")
    for t in m["times"]:
        if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", t):
            errors.append(f"{m['fact_id']} bad time {t}")
    if m["prn"] and m["times"]:
        errors.append(f"{m['fact_id']} PRN with times")
print("medication count:", len(p["medications"]))

# ascii, phones, emails
if not raw.isascii():
    bad = sorted({c for c in raw if ord(c) > 127})
    errors.append(f"non-ascii chars: {bad}")
for ph in re.findall(r"\b\d{3}-\d{3}-\d{4}\b", raw):
    a, b, c = ph.split("-")
    if b != "555" or not (100 <= int(c) <= 199):
        errors.append(f"phone out of fictional range: {ph}")
for em in re.findall(r"[\w.+-]+@[\w.-]+", raw):
    dom = em.split("@")[1].rstrip(".")
    if dom not in ("example.com", "example.org"):
        errors.append(f"email domain not example: {em}")
# all iso dates parse
for ds in re.findall(r"\b(20\d\d|19\d\d)-(\d\d)-(\d\d)\b", raw):
    try:
        dt.date(int(ds[0]), int(ds[1]), int(ds[2]))
    except ValueError:
        errors.append(f"bad date {ds}")
# weekday sanity on appointments
for a in p["appointments"]:
    if "date" in a and "day" in a:
        wd = dt.date.fromisoformat(a["date"]).strftime("%A")
        if wd != a["day"]:
            errors.append(f"{a['fact_id']} weekday mismatch {a['date']} {a['day']} vs {wd}")
    for x in a.get("dates", []):
        wd = dt.date.fromisoformat(x).strftime("%A")
        if a["fact_id"] == "appt.hh_nurse_weekly" and wd != "Tuesday":
            errors.append(f"RN date not Tuesday {x}")
        if a["fact_id"] == "appt.pt_home_visits" and wd not in ("Monday", "Wednesday", "Friday"):
            errors.append(f"PT date not MWF {x}")
# age check
dob = dt.date.fromisoformat(p["patient"]["dob"])
asof = dt.date(2026, 11, 27)
age = asof.year - dob.year - ((asof.month, asof.day) < (dob.month, dob.day))
if age != 78 or p["patient"]["age"] != 78:
    errors.append(f"age mismatch {age}")
# scores
fs = p["functional_status"]
for key in ("katz", "lawton", "morse"):
    s = sum(i["score"] for i in fs[key]["items"])
    if s != fs[key]["total"]:
        errors.append(f"{key} total {fs[key]['total']} != sum {s}")
# aspirin course
asp = next(m for m in p["medications"] if m["fact_id"] == "med.aspirin")
days = (dt.date.fromisoformat(asp["end_date"]) - dt.date.fromisoformat(asp["start_date"])).days + 1
print("aspirin course days:", days)

print("ERRORS:" if errors else "OK - no errors")
for e in errors:
    print("  -", e)
sys.exit(1 if errors else 0)
