"""Replay the ten archived requests through the UI in isolated fictional visits per browser.
The voice case supplies a synthetic browser transcript. No paid model or microphone.
The separate Node evaluation still uses a fresh database per case.
"""
import json
import re
from playwright.sync_api import expect, sync_playwright
from linked_visits import ROOT, button, visit

CASES = json.loads((ROOT / "tests/family/calendar_cases.json").read_text())
assert len(CASES) == 10

# The two park edits expect different versions of the original activity.
# Nani's call overlaps Puzzle club, and Story circle must be declined before
# Origami is added. Keep these as coherent visits, including prior approvals.
VISITS = [
    ["Decline", "24-hour clock"],
    ["Occupied time", "Unknown target", "Day boundary"],
    ["Named event", "Voice and duration", "Reschedule"],
    ["Carer handoff", "Shorter activity"],
]
BY_NAME = {case["name"]: case for case in CASES}
assert sorted(name for group in VISITS for name in group) == sorted(BY_NAME)


def rows(agenda):
    return agenda.locator(".pd-event").evaluate_all("""items => items.map(e => [
      e.querySelector("time").dateTime, e.querySelector("strong").textContent
    ])""")


def run(page, site, case, *, first):
    expected = case["expected"]
    explain = isinstance(expected, str)
    carer = not explain and expected.get("role") == "family_caregiver"
    voice = not explain and expected.get("voice")
    if voice:
        page.add_init_script("""
        window.SpeechRecognition = class {
          start() { setTimeout(() => {
            this.onresult({resultIndex:0, results:[{isFinal:true, 0:{transcript: %s}}]});
            this.onend();
          }, 30); }
          stop() {} abort() {}
        };
        """ % json.dumps(case["text"]))
    page.goto(site if carer else site + "/calendar")
    if first:
        button(page, "^Carer$" if carer else "^Parent$").click()
    panel = page.locator("#assistant-panel")
    agenda = page.locator(".pc-agenda")
    if carer:
        button(page, "^Full chat & voice$").click()
    else:
        expect(agenda).to_contain_text("Park with Ruth")
        before = rows(agenda)
        button(page, "^Ask Saathi about the calendar$").click()
    if voice:
        panel.get_by_role("radio", name="Voice").click()
        button(panel, "Tap to talk").click()
        expect(panel.get_by_label("Review voice message")).to_have_value(case["text"])
        button(panel, "^Send$").click()
    else:
        # A returning parent keeps the dictation preference from the voice case.
        panel.get_by_role("radio", name="Text", exact=True).click()
        question = panel.locator("#assistant-input")
        question.fill(case["text"])
        question.press("Enter")
    approve = button(panel, "^Approve$")
    reject = button(panel, "^Reject$")
    if carer:
        expect(panel.get_by_text("Waiting for parent review")).to_be_visible()
        expect(approve).to_have_count(0)
        button(panel, "Close assistant").last.click()
        page.get_by_role("link", name="Saathi home").click()
        button(page, "^Parent$").click()
        expect(page.get_by_text("Pending approval · Calendar unchanged")).to_be_visible()
        expect(page.locator(".pd-plan")).not_to_contain_text(expected["title"])
        button(page, "^Approve$").click()
        expect(page.locator(".pd-plan")).to_contain_text(expected["title"])
        page.get_by_role("link", name="Full calendar").click()
    elif explain:
        expect(panel).to_contain_text(re.compile(expected, re.I))
        expect(approve).to_have_count(0)
        expect(reject).to_have_count(0)
    else:
        expect(approve).to_have_count(1)
        expect(reject).to_have_count(1)
        expect(panel).to_contain_text(expected["title"])
        assert rows(agenda) == before, "calendar changed at preview"
        (reject if expected.get("reject") else approve).click()
        expect(approve).to_have_count(0)
    if not carer:
        button(panel, "Close assistant").last.click()
    expect(agenda).to_contain_text("Park with Ruth")
    page.reload()
    expect(agenda).to_contain_text("Park with Ruth")
    if explain or expected.get("reject"):
        assert rows(agenda) == before, "calendar changed after decline or explanation"
        return
    title = expected["title"]
    row = agenda.locator(".pd-event").filter(has_text=title)
    expect(row).to_have_count(1)
    expect(row.locator("time")).to_have_attribute("datetime", "2026-12-03T" + expected["time"])
    expect(row.locator("strong")).to_have_text(title)
    if not carer:
        assert [item for item in rows(agenda) if item[1] != title] == [item for item in before if item[1] != title]
    row.click()
    expect(page.get_by_role("dialog")).to_contain_text(str(expected["duration"]) + " min")


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine, width in ((pw.chromium, 1280), (pw.webkit, 390)):
            browser = engine.launch()
            for group in VISITS:
                # Keep related approvals in one family and isolate the two timelines.
                with visit() as site, browser.new_context(viewport={"width": width, "height": 850}) as household:
                    household.set_default_timeout(9000)
                    for i, name in enumerate(group):
                        page = household.new_page()
                        try:
                            run(page, site, BY_NAME[name], first=i == 0)
                            print("PASS", engine.name, name, flush=True)
                        finally:
                            page.close()
            browser.close()
