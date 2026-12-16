"""Browser tests against disposable fictional visits. Build with VITE_FIXTURE_PREVIEW=true."""
import re

from playwright.sync_api import expect, sync_playwright
from linked_visits import button, visit


def exercise(browser, url, width):
    page = browser.new_page(viewport={"width": width, "height": 844})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(8000)
    page.goto(url + "/calendar?date=2026-12-04")
    expect(page.get_by_text("Demo your profile")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    button(page, "^Parent$").click()
    agenda = page.locator(".pc-agenda")
    selected = page.locator(".pc-grid button[aria-pressed=true]")
    expect(agenda).to_contain_text("Tomorrow")
    expect(selected).to_have_attribute("aria-label", re.compile("Friday, December 4, 2026, [0-9]+ items"))
    assert page.evaluate("document.querySelector('main').scrollWidth <= innerWidth")

    button(page, "^Next month$").click()
    expect(agenda).to_contain_text("January 4, 2027")
    expect(agenda).to_contain_text("No events on the calendar")
    selected.press("ArrowLeft")
    expect(selected).to_be_focused()
    expect(agenda).to_contain_text("January 3, 2027")
    button(page, "^Previous month$").click()
    expect(agenda).to_contain_text("Park with Ruth")
    button(page, "^Show all .* items$").click()
    expect(agenda).to_contain_text("School bus")
    button(page, "^Show upcoming$").click()
    agenda.locator(".pd-event").filter(has_text="Maple Street Pharmacy").click()
    expect(page.get_by_role("dialog")).to_contain_text("Maple Street Pharmacy")
    button(page, "^Close task details$").click()
    button(page, "^Ask Saathi about the calendar$").click()
    expect(page.locator("#assistant-input")).to_be_focused()
    page.keyboard.press("Escape")

    expect(page.locator("#assistant-panel")).not_to_be_visible()
    expect(page.get_by_role("button", name="Google Calendar")).to_have_count(0)
    dialog = page.locator("dialog")

    button(page, "^Next day$").click()
    button(page, "^Add event$").click()
    expect(dialog.locator("input[type=date]")).to_have_value("2026-12-04")
    dialog.get_by_label("Event title").fill("Afternoon snack")
    dialog.get_by_label("Category").select_option("meal")
    time = dialog.get_by_label("Time")
    save = dialog.get_by_role("button", name="Add to calendar")
    submitted_times = []

    def record_time(request):
        if request.url.endswith("/tools/create_task"):
            submitted_times.append(request.post_data_json["start_at"])

    page.on("request", record_time)
    time.fill("2:75 PM")
    save.click()
    expect(time).to_have_attribute("aria-invalid", "true")
    expect(time).to_have_accessible_description(re.compile(r"\S"))
    assert not submitted_times

    # Type the displayed 12-hour time rather than filling a pre-normalized value.
    time.clear()
    time.press_sequentially("2:30 PM")
    save.click()
    snack = agenda.get_by_role("button", name=re.compile("Afternoon snack")).locator("time")
    expect(snack).to_have_attribute("datetime", "2026-12-04T14:30")
    assert submitted_times == ["2026-12-04T14:30"]

    button(page, "^Add event$").click()
    dialog.get_by_label("Event title").fill("Family art project")
    dialog.get_by_label("Time").fill("19:10")
    dialog.get_by_label("Minutes").fill("10")
    save.click()
    expect(agenda).to_contain_text("Family art project")
    assert submitted_times == ["2026-12-04T14:30", "2026-12-04T19:10"]
    page.reload()
    expect(snack).to_have_attribute("datetime", "2026-12-04T14:30")
    art = agenda.get_by_role("button", name=re.compile("Family art project")).locator("time")
    expect(art).to_have_attribute("datetime", "2026-12-04T19:10")
    button(page, "^Today$").click()
    expect(agenda).to_contain_text("Park with Ruth")
    expect(agenda).not_to_contain_text("Family art project")
    button(page, "^Friday, December 4, 2026").click()
    expect(agenda).to_contain_text("Family art project")
    # Carry across a year boundary, then fetch January independently.
    button(page, "^Add event$").click()
    dialog.get_by_label("Event title").fill("Overnight trip")
    dialog.locator("input[type=date]").fill("2026-12-31")
    dialog.get_by_label("Time", exact=True).fill("11:50 PM")
    save.click()
    trip = agenda.locator(".pd-event").filter(has_text="Overnight trip")
    expect(trip.locator("time")).to_have_attribute("datetime", "2026-12-31T23:50")
    button(page, "^Next day$").click()
    expect(agenda).to_contain_text("January 1, 2027")
    expect(trip.locator("time")).to_have_attribute("datetime", "2027-01-01T00:20")
    page.reload()
    expect(agenda).to_contain_text("January 1, 2027")
    expect(trip).to_have_count(1)
    expect(trip.locator("time")).to_have_attribute("datetime", "2027-01-01T00:20")
    expect(trip).to_contain_text("previous day")
    trip.click()
    expect(page.get_by_role("dialog")).to_contain_text("Jan 1")
    button(page, "^Close task details$").click()
    button(page, "^Next day$").click()
    expect(trip).to_have_count(0)
    page.get_by_role("link", name="Back to Today").click()
    expect(page.locator(".pd-plan")).to_contain_text("Park with Ruth")
    assert not errors, errors
    print("PASS calendar deep link, navigation, details, assistant and saved event", width)


def overlap(browser, url, path):
    page = browser.new_page()
    page.goto(url + path)
    button(page, "^Parent$").click()
    button(page, "^Add event$").click()
    form = page.locator("dialog")
    title = form.get_by_label("Event title")
    title.fill("Quiet break")
    form.get_by_label("Time", exact=True).fill("4:37 PM")
    form.get_by_label("Category").select_option("break")
    form.get_by_label("Minutes").fill("10")
    save = form.get_by_role("button", name="Add to calendar")
    choices, attempts = [], []

    def choose(dialog):
        choices.append(dialog.message)
        dialog.dismiss() if len(choices) == 1 else dialog.accept()

    def record(request):
        if request.url.endswith("/tools/create_task"):
            attempts.append(request.post_data_json.get("confirm_overlap", False))

    page.on("dialog", choose)
    page.on("request", record)
    with page.expect_event("dialog", timeout=8000):
        save.click()
    expect(save).to_be_enabled()
    assert len(choices) == 1 and "Speech therapy" in choices[0], (choices, attempts, form.inner_text())
    expect(title).to_have_value("Quiet break")
    expect(form.get_by_label("Time", exact=True)).to_have_value("4:37 PM")
    assert attempts == [False]
    save.click()
    expect(form).not_to_be_visible()
    assert len(choices) == 2 and attempts == [False, False, True]
    page.goto(url + "/calendar")
    expect(page.locator(".pc-agenda .pd-event").filter(has_text="Quiet break")).to_have_count(1)
    page.close()
    print("PASS cancel, preserve draft, then confirm one overlap", path)


def sign_in(browser, url):
    page = browser.new_page()
    page.goto(url + "/login")
    expect(page.locator("#email")).not_to_be_visible()
    button(page, "^Sign in$").click()
    expect(page.locator("#email")).to_be_visible()
    button(page, "^Back to profiles$").click()
    expect(button(page, "^Parent$")).to_be_visible()
    button(page, "^Sign in$").click()
    page.locator("#email").fill("anjali.rao@example.com")
    page.locator("#password").fill("synthetic-demo-only")
    button(page, "^Show password$").click()
    expect(page.locator("#password")).to_have_attribute("type", "text")
    button(page, "^Hide password$").click()
    expect(page.locator("#password")).to_have_attribute("type", "password")
    page.locator("form button[type=submit]").click()
    expect(page.locator(".pd-plan")).to_be_visible()
    grandma = browser.new_page()
    grandma.goto(url + "/calendar")
    button(grandma, r"^Carer$").click()
    expect(button(grandma, "^Full chat & voice$")).to_be_visible()
    expect(grandma).not_to_have_url(re.compile("/calendar"))
    expect(grandma.locator(".pc-shell")).to_have_count(0)
    print("PASS email sign-in and Grandma routing")


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine, width in [(pw.chromium, 1360), (pw.webkit, 390)]:
            # Start while the pharmacy call is still eligible for the upcoming list.
            with visit("15:35", linked=True) as site:
                browser = engine.launch()
                exercise(browser, site, width)
                sign_in(browser, site)
                with visit(linked=True) as other:
                    overlap(browser, other, "/prepare" if width == 390 else "/calendar")
                browser.close()
