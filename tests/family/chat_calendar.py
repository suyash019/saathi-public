"""A parent uses Ask Saathi on Calendar in a fresh fictional visit."""
import sys

from playwright.sync_api import expect, sync_playwright
from linked_visits import button, visit


def exercise(browser, url, width):
    page = browser.new_page(viewport={"width": width, "height": 844})
    page.set_default_timeout(7000)
    page.goto(url + "/calendar")
    button(page, "^Parent$").click()
    agenda = page.locator(".pc-agenda")
    panel = page.locator("#assistant-panel")
    question = panel.locator("#assistant-input")
    expect(agenda).to_contain_text("Park with Ruth")

    button(page, "^Ask Saathi about the calendar$").click()
    question.fill("How are you?")
    question.press("Enter")
    expect(panel.get_by_text("thanks for asking", exact=False).last).to_be_visible()
    expect(panel.get_by_text("Built-in reply", exact=True).last).to_be_visible()
    button(panel, "Close assistant").last.click()

    def propose(prompt, summary, approve=True):
        button(page, "^Ask Saathi about the calendar$").click()
        question.fill(prompt)
        question.press("Enter")
        expect(panel.get_by_text(summary, exact=False).last).to_be_visible()
        act = button(panel, "^Approve$" if approve else "^Reject$")
        expect(act).to_be_visible()
        if prompt.startswith("Add"):
            expect(agenda).not_to_contain_text("Puppet show")
        act.click()
        expect(act).to_have_count(0)
        button(panel, "Close assistant").last.click()
        expect(panel).not_to_be_visible()

    propose("Add Puppet show at 8 PM for 20 minutes", "8:00 PM (20 min)")
    row = agenda.locator(".pd-event").filter(has_text="Puppet show")
    expect(row).to_have_count(1)
    expect(row).to_contain_text("8:00")
    propose("Move Puppet show to 8:45 pm", "to 8:45 PM")
    expect(row).to_contain_text("8:45")
    propose("Move Puppet show to 9:15 pm", "to 9:15 PM", False)
    page.reload()
    expect(row).to_contain_text("8:45")
    expect(row).to_have_count(1)
    propose("Fit in 20 minutes of reading after dinner", "7:05 PM (20 min)")
    expect(agenda.locator(".pd-event").filter(has_text="reading")).to_contain_text("7:05")
    button(page, "^Ask Saathi about the calendar$").click()
    question.fill("Add origami at 9 pm for 15 minutes")
    question.press("Enter")
    expect(panel.get_by_text('overlaps "origami"', exact=False).last).to_be_visible()
    expect(button(panel, "^Approve$")).to_have_count(0)
    for prompt, expected in [
        ("Add origami at 9:10 pm for 15 minutes", "9:10 PM (15 min)"),
        ("Actually, move that to 9:30 pm", "9:30 PM (15 min)"),
        ("Make it 20 minutes", "9:30 PM (20 min)"),
    ]:
        question.fill(prompt)
        question.press("Enter")
        expect(panel.get_by_text(expected, exact=False).last).to_be_visible()
        expect(button(panel, "^Approve$")).to_have_count(1)
        expect(agenda).not_to_contain_text("origami")
    button(panel, "^Approve$").click()
    expect(button(panel, "^Approve$")).to_have_count(0)
    button(panel, "Close assistant").last.click()
    folded = agenda.locator(".pd-event").filter(has_text="origami")
    expect(folded).to_have_count(1)
    expect(folded).to_contain_text("9:30")
    expect(folded).to_contain_text("20 min")
    print("PASS parent chat add, move, reject and reload", width)
    page.context.close()


def appointment_gap(browser, url, width):
    page = browser.new_page(viewport={"width": width, "height": 844})
    page.goto(url + "/calendar")
    button(page, "^Parent$").click()
    agenda = page.locator(".pc-agenda")
    appointment = agenda.locator(".pd-event").filter(has_text="Speech therapy")
    expect(appointment).to_contain_text("4:30")
    button(page, "^Ask Saathi about the calendar$").click()
    panel = page.locator("#assistant-panel")
    question = panel.locator("#assistant-input")
    question.fill("Fit in 15 minutes of dancing after speech therapy")
    question.press("Enter")
    expect(panel.get_by_text("5:45 PM (15 min)", exact=False).last).to_be_visible(timeout=20000)
    expect(agenda).not_to_contain_text("dancing")
    button(panel, "^Approve$").click()
    expect(button(panel, "^Approve$")).to_have_count(0)
    page.reload()
    expect(agenda.locator(".pd-event").filter(has_text="dancing")).to_contain_text("5:45")
    expect(appointment).to_contain_text("4:30")
    print("PASS new activity after a fixed appointment, approved and reloaded", width)
    page.context.close()


def carer_to_parent(browser, url):
    page = browser.new_page()
    page.set_default_timeout(8000)
    page.goto(url)
    button(page, "^Carer$").click()
    button(page, "^Full chat & voice$").click()
    panel = page.locator("#assistant-panel")
    question = panel.locator("#assistant-input")
    question.fill("Add Story hour at 7:15 PM for 10 minutes")
    question.press("Enter")
    expect(panel.get_by_text("Waiting for parent review")).to_be_visible()
    expect(button(panel, "^Approve$")).to_have_count(0)
    button(panel, "Close assistant").last.click()
    page.get_by_role("link", name="Saathi home").click()
    button(page, "^Parent$").click()
    page.wait_for_url(url + "/prepare")
    plan = page.locator(".pd-plan")
    expect(plan).not_to_contain_text("Story hour")
    expect(page.get_by_text("Pending approval · Calendar unchanged")).to_be_visible()
    button(page, "^Approve$").click()
    expect(plan).to_contain_text("Story hour")
    page.reload()
    expect(plan).to_contain_text("Story hour")
    print("PASS carer draft, parent approval and refreshed plan")


if __name__ == "__main__":
    apple = "--apple" in sys.argv
    with sync_playwright() as pw:
        with visit(apple=apple) as url:
            browser = pw.chromium.launch()
            carer_to_parent(browser, url)
            browser.close()
        for engine, width in [(pw.chromium, 1280), (pw.webkit, 390)]:
            browser = engine.launch()
            with visit(apple=apple) as url:
                exercise(browser, url, width)
            with visit(apple=apple) as url:
                appointment_gap(browser, url, width)
            browser.close()
