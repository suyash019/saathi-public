"""Run after VITE_FIXTURE_PREVIEW=true npm run build. Uses only disposable local visits."""
import re
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit


def exercise(browser, url, width):
    page = login(browser, "Parent", url)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_viewport_size({"width": width, "height": 870})
    expect(page.get_by_role("heading", name="Good afternoon, Michelle.")).to_be_visible()
    page.get_by_text("Today’s notes", exact=True).click()
    page.get_by_text("Schedule updates", exact=True).click()
    expect(page.get_by_text("No recent schedule updates for Timmy.", exact=True)).to_be_visible()
    page.get_by_text("Schedule updates", exact=True).click()
    expect(page.locator(".pd-summary")).to_contain_text("slept badly")
    expect(page.locator(".pd-summary")).to_contain_text("Swimming")
    expect(page.locator(".pd-alert strong")).to_have_text(re.compile(r"^Due by (5:30\s*PM|17:30)$", re.I))
    expect(page.locator(".pd-circle")).to_contain_text("Grandma")
    expect(page.locator(".pd-plan")).to_contain_text("Park with Ruth")
    assert page.evaluate("document.querySelector('main').scrollWidth <= innerWidth")
    page.locator(".pd-sources a").first.click()
    expect(page).to_have_url(re.compile("/documents/.+page=1"))
    page.go_back()
    q = page.get_by_role("textbox", name="Ask Saathi about Timmy")
    expect(button(page, "What did school say")).to_have_count(0)
    q.fill("What did school say?")
    q.press("Enter")
    chat = page.get_by_role("log", name="Conversation with Saathi")
    expect(chat).to_contain_text(re.compile("swim|lunch|tired|music", re.I))
    q.fill("How does Timmy say no?")
    q.press("Enter")
    expect(chat).to_contain_text(re.compile("turn|away", re.I))
    button(page, "Hide conversation").click()
    button(page, "Resume conversation").click()
    expect(chat).to_contain_text("How does Timmy say no?")
    button(page, "Hide conversation").click()
    page.locator(".pd-alert").click()
    expect(page.get_by_role("dialog")).to_contain_text("Maple Street Pharmacy")
    button(page, "Close task details").click()
    button(page, "All day").click()
    expect(page.locator(".pd-plan")).to_contain_text("School bus")
    button(page, "Show upcoming").click()
    button(page, "Add event").click()
    dialog = page.locator("dialog")
    dialog.get_by_label("Event title").fill("Art at home")
    dialog.get_by_label("Time").fill("19:10")
    dialog.get_by_label("Minutes").fill("10")
    dialog.get_by_role("button", name="Add to calendar").click()
    expect(page.locator(".pd-plan")).to_contain_text("Art at home")
    page.reload()
    expect(page.locator(".pd-plan")).to_contain_text("Art at home")
    expect(page.locator(".pd-plan")).to_contain_text("Park with Ruth")
    expect(page.locator(".pd-plan .lucide-palette")).to_have_count(1)
    for label in ["Note", "Photo", "Health PDF", "School email"]:
        expect(button(page, "^" + label + "$")).to_have_count(0)
    page.get_by_role("link", name="Records", exact=True).click()
    button(page, "^Add record$").click()
    expect(button(dialog, "^School email$")).to_have_count(0)
    button(dialog, "^Note$").click()
    dialog.get_by_role("textbox").fill("We finished a fictional art project today.")
    button(page, "Save entry").click()
    expect(dialog).to_contain_text("Saved")
    page.keyboard.press("Escape")
    for label in ["Health PDF", "Photo"]:
        button(page, "^Add record$").click()
        button(dialog, "^" + label + "$").click()
        picker = dialog.locator("input[type=file]")
        expect(picker).to_be_visible()
        if width == 1360:
            # Two disposable, fictional sources. The local server has no live OCR.
            source = browser.new_page()
            source.set_content("<p>Fictional Thursday update. We made paper stars today.</p>")
            if label == "Health PDF":
                payload = {"name": "Sample visit.pdf", "mimeType": "application/pdf", "buffer": source.pdf()}
            else:
                payload = {"name": "Sample photo.png", "mimeType": "image/png", "buffer": source.screenshot()}
            source.close()
            picker.set_input_files(payload)
            button(page, "Upload and process").click()
            expect(dialog).to_contain_text("Added to Records", timeout=15000)
            if label == "Photo":
                expect(dialog).to_contain_text(re.compile("no OCR|not searchable", re.I))
            dialog.get_by_role("link", name="Open Records").click()
            expect(page).to_have_url(re.compile("/documents$"))
            expect(page.locator(f'a[title="{payload["name"]}"]').first).to_be_visible()
        else:
            page.keyboard.press("Escape")
    page.get_by_role("link", name="Back to Today").click()
    expect(page.get_by_role("link", name="Calendar settings")).to_have_count(0)
    page.get_by_role("link", name="Family & access").click()
    expect(page).to_have_url(re.compile("/family$"))
    expect(page.get_by_role("heading", name="Timmy’s care circle")).to_be_visible()
    page.go_back()
    page.get_by_role("link", name="Full calendar").click()
    expect(page).to_have_url(re.compile("/calendar$"))
    expect(page.locator(".pc-agenda")).to_contain_text("Art at home")
    page.get_by_role("link", name="Week view").click()
    expect(page).to_have_url(re.compile("tab=schedule"))
    expect(page.get_by_text("Art at home", exact=True).first).to_be_visible()
    assert not errors, errors
    print("PASS parent home", width)


def approve_from_home(chromium, webkit, url):
    mom = login(chromium, "Parent", url)
    mom.wait_for_url(url + "/prepare")
    # This fictional visit is shared by two browsers and requires parent review.
    mom.goto(url + "/family")
    # The shared rehearsal lists saved permissions. The private demo's
    # editable delegation control is exercised in linked_visits.py.
    expect(mom.get_by_role("heading", name="What Grandma can do")).to_be_visible()
    expect(mom.get_by_text("Suggest schedule changes for a parent to approve", exact=True)).to_be_visible()
    mom.goto(url + "/prepare")
    grandma = login(webkit, "Carer", url)
    plan = mom.locator(".pd-plan")
    expect(plan).to_contain_text("Park with Ruth")
    button(grandma, "^Full chat & voice$").click()
    panel = grandma.locator("#assistant-panel")
    question = panel.locator("#assistant-input")
    question.fill("Ruth can't come today")
    question.press("Enter")
    button(panel, "^See every option$").last.click()
    button(panel, "^Show Timmy$").click()
    button(panel, "^Art at home$").click()
    choice = panel.get_by_role("listitem").filter(has_text="Make art at home").last
    for box in choice.get_by_role("checkbox").all():
        box.check()
    button(panel, "^Suggest Art at home$").click()
    expect(panel.get_by_text("Ready for parent review")).to_be_visible()
    mom.reload()
    review = mom.locator(".pd-attention")
    expect(review).to_contain_text("Pending approval")
    expect(plan).to_contain_text("Park with Ruth")
    expect(plan).not_to_contain_text("Make art at home")
    review.get_by_role("button", name="Approve", exact=True).click()
    expect(plan).to_contain_text("Make art at home")
    expect(plan).not_to_contain_text("Park with Ruth")
    expect(review).not_to_contain_text("Pending approval")
    grandma.reload()
    expect(button(grandma, "^Make art at home")).to_be_visible()
    print("PASS Grandma proposes and Mom approves on Today")


if __name__ == "__main__":
    with sync_playwright() as pw:
        with visit(linked=True) as site:
            approve_from_home(pw.chromium.launch(), pw.webkit.launch(), site)
        for engine, width in [(pw.chromium, 1360), (pw.webkit, 390)]:
            with visit() as site:
                browser = engine.launch()
                exercise(browser, site, width)
                browser.close()
