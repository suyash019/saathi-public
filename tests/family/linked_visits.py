"""Local development smoke test. Uses only newly seeded fictional visits."""

import re
import subprocess
from contextlib import contextmanager
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PARK = "On the calendar: 5:00 PM Park with Ruth"
ART = "On the calendar: 5:00 PM Make art at home"


@contextmanager
def visit(start="16:05", *, linked=False, apple=False):
    proc = subprocess.Popen(
        ["node", "scripts/local-visit.js", start, *(["--linked"] if linked else []), *(["--apple"] if apple else [])],
        cwd=ROOT, text=True, stdout=subprocess.PIPE
    )
    try:
        for line in proc.stdout:
            match = re.search(r"Caregiver platform on (http://127\.0\.0\.1:\d+)", line)
            if match:
                # Drain access logs while the browser runs so the server cannot block on a full pipe.
                Thread(target=lambda: sum(1 for _ in proc.stdout), daemon=True).start()
                yield match.group(1)
                return
        raise RuntimeError("The local visit failed to start")
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def button(page, name):
    return page.get_by_role("button", name=re.compile(name, re.I))


def login(browser, role, url):
    page = browser.new_page()
    page.set_default_timeout(8000)
    page.goto(url)
    button(page, role).click()
    return page


def review(mom, pattern):
    # Each caller has just navigated to Review or explicitly reloaded it.
    box = mom.get_by_role("textbox", name="Update for the family")
    expect(box).to_have_value(re.compile(pattern))
    return box.input_value()


def rehearse(chromium, webkit, url):
    mom = login(chromium, "Parent", url)
    mom.wait_for_url(url + "/prepare")
    # This visit exercises the approval-required path by turning off Grandma's grant.
    mom.goto(url + "/family")
    expect(mom.get_by_role("heading", name="Timmy’s care circle")).to_be_visible()
    grant = mom.get_by_role("checkbox", name="Manage routine activities during visits")
    expect(grant).to_be_checked()
    grant.click()
    expect(grant).not_to_be_checked()
    expect(mom.get_by_text("You’ll get a request before an activity changes.")).to_be_visible()
    mom.goto(url + "/prepare")
    grandma = mom
    link = mom.get_by_text("Review the shared plan", exact=True)
    expect(link).to_be_visible()
    expect(mom.get_by_text("Send the handover")).to_have_count(0)
    link.click()
    expect(mom.get_by_role("heading", name="How the afternoon went")).to_be_visible()
    assert "Pending approval" not in review(mom, PARK)
    def switch(role):
        mom.get_by_role("link", name="Saathi home").click()
        button(mom, role).click()
        mom.wait_for_url(url + ("/prepare" if role == "^Parent$" else "/"))
    switch("^Carer")
    expect(button(grandma, "^Park with Ruth")).to_be_visible()
    button(grandma, "^Full chat & voice$").click()
    panel = grandma.locator("#assistant-panel")
    expect(panel.get_by_role("group", name="Assistant tasks")).to_have_count(0)
    question = panel.locator("#assistant-input")
    question.fill("Ruth can't come today")
    question.press("Enter")
    button(panel, "^See every option$").last.click()

    # Neither must clear a prior explicit choice without proposing a replacement.
    button(panel, "^Show Timmy$").click()
    button(panel, "^Rest$").click()
    picked = panel.get_by_text("Timmy chose this", exact=True)
    expect(picked).to_have_count(1)
    button(panel, "^Show Timmy$").click()
    button(panel, "^Neither$").click()
    expect(picked).to_have_count(0)
    expect(panel.get_by_text("Neither selected.")).to_be_visible()
    expect(button(panel, "Ready for parent review")).to_have_count(0)

    button(panel, "^Show Timmy$").click()
    button(panel, "^Art at home$").click()
    for box in panel.get_by_role("listitem").filter(has_text="Make art at home").last.get_by_role("checkbox").all():
        box.check()
    button(panel, "^Suggest Art at home$").click()
    expect(panel.get_by_text("Ready for parent review")).to_be_visible()
    button(panel, "Close assistant").last.click()
    expect(grandma.get_by_text("Waiting for parent review").first).to_be_visible()
    expect(button(grandma, "^Approve$")).to_have_count(0)
    expect(button(grandma, "^Park with Ruth")).to_be_visible()
    switch("^Parent$")
    mom.goto(url + "/review")
    pending = review(mom, "Pending approval")
    assert PARK in pending and ART not in pending
    mom.goto(url + "/prepare")
    button(mom, "^Approve$").click()
    expect(mom.locator(".pd-plan")).to_contain_text("Make art at home")
    switch("^Carer")
    expect(button(grandma, "^Make art at home")).to_be_visible()
    expect(button(grandma, "^Park with Ruth")).to_have_count(0)
    switch("^Parent$")
    mom.goto(url + "/review")
    approved = review(mom, ART)
    assert "Pending approval" not in approved and PARK not in approved

    switch("^Carer")
    button(grandma, "^Record Baclofen").click()
    button(grandma, "^Reminder given$").click()
    expect(grandma.get_by_text("Reminder recorded · intake unconfirmed").first).to_be_visible()
    grandma.keyboard.press("Escape")
    switch("^Parent$")
    mom.goto(url + "/review")
    assert ART in review(mom, "6:00 PM .*Reminder recorded · intake unconfirmed")
    print("PASS linked approval, decline, reminder and refreshed review")

    with visit() as fresh_url:
        other = webkit.new_page()
        other.clock.install()
        other.goto(fresh_url)
        button(other, r"^Carer$").click()
        expect(button(other, "^Park with Ruth")).to_be_visible()
        expect(button(other, "^Make art at home")).to_have_count(0)
        expect(button(other, "^Record Baclofen")).to_be_visible()
        # The server offsets whole minutes and keeps the seconds at boot. Login can cross the minute.
        expect(other.get_by_text("Simulated time")).to_be_visible()
        clock = other.locator(".pd-date")
        expect(clock).to_be_visible()
        expect(clock).to_have_text(re.compile(r"Thu, Dec 3 · (?:4:0[56]\s*PM|16:0[56])", re.I))
        initial = clock.text_content()
        other.clock.fast_forward(60_000)
        expect(clock).not_to_have_text(initial)
        expect(clock).to_have_text(re.compile(r"Thu, Dec 3 · (?:4:0[67]\s*PM|16:0[67])", re.I))
        expect(other.get_by_text("Reminder recorded · intake unconfirmed")).to_have_count(0)
        expect(other.get_by_text("Waiting for parent review")).to_have_count(0)
        mom.reload()
        assert ART in review(mom, "6:00 PM .*Reminder recorded")
        print("PASS fresh Thursday and return to the original visit")


if __name__ == "__main__":
    with sync_playwright() as pw, visit() as first_url:
        rehearse(pw.chromium.launch(), pw.webkit.launch(), first_url)
