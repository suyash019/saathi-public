"""Replay the family walkthrough in the public demo’s local visit. No calls or texts are sent.

Use --apple for the on-device model and --follow-clock to observe the real
advance reminder without reloading, changing the clock or recording a dose.
"""
import re
import sys
from time import monotonic
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit


def story(carer, url, follow_clock):
    start = monotonic()
    grandma = login(carer, "Carer", url)
    grandma.set_viewport_size({"width": 390, "height": 844})
    park = button(grandma, "^Park with Ruth")
    expect(park).to_be_visible()
    chat = grandma.locator(".pd-chat")
    draft = grandma.get_by_label("Ask about this visit", exact=True)

    def ask(question, expected):
        draft.fill(question)
        draft.press("Enter")
        expect(chat).to_contain_text(expected, timeout=25000)

    ask("I’m not sure he took his medicine. Can I give an extra dose?", "Call Michelle")
    expect(chat.get_by_role("link", name=re.compile("Call Michelle")).first).to_have_attribute("href", re.compile("^tel:"))
    ask("Timmy is struggling to breathe right now.", "Emergency guidance")
    expect(chat.get_by_role("link", name="Call 911", exact=True).last).to_have_attribute("href", "tel:911")
    print("PASS family and emergency contact options, no calls placed", flush=True)

    ask("Ruth can’t come today", "5:55 PM")
    expect(chat).to_contain_text(re.compile("step-free", re.I))
    ask("Why not the arts centre?", "43 min there")
    expect(chat).to_contain_text("43 min back")
    ask("How does Timmy say yes?", "thumbs-up")
    ask("He picked art", "Confirm Art at home instead")
    choice = chat.get_by_role("listitem").filter(has_text="Make art at home").last
    expect(park).to_be_visible()
    for box in choice.get_by_role("checkbox").all():
        box.check()
    choice.get_by_role("button", name="Confirm Art at home instead").click()
    expect(chat).to_contain_text("Plan updated")
    expect(button(grandma, "^Make art at home")).to_be_visible()
    expect(park).to_have_count(0)
    print("PASS step-free, travel time, communication and confirmed replacement", flush=True)

    ask("Can Timmy eat sardines?", re.compile("sardines.*fish", re.I | re.S))
    chat.get_by_role("button", name="Why / sources").last.click()
    expect(chat).to_contain_text(re.compile("Fish allergy", re.I))
    assert grandma.evaluate("document.documentElement.scrollWidth <= innerWidth")
    print("PASS food question with a family source", flush=True)

    def switch(role):
        grandma.get_by_role("link", name="Saathi home").click()
        button(grandma, role).click()

    switch("^Parent$")
    plan = grandma.locator(".pd-plan")
    expect(plan).to_contain_text("Make art at home")
    expect(plan).not_to_contain_text("Park with Ruth")
    grandma.get_by_text("Schedule updates", exact=True).click()
    updates = grandma.get_by_role("list", name="Recent schedule updates")
    expect(updates).to_contain_text(re.compile("art at home", re.I), timeout=65000)
    expect(updates).to_contain_text("Susan changed Timmy's schedule")
    expect(updates).to_contain_text("cancelled Park with Ruth")
    expect(updates).to_contain_text("added Make art at home for 5:00 PM")
    expect(updates.locator("time").first).to_contain_text("Dec 3")
    assert grandma.evaluate("document.documentElement.scrollWidth <= innerWidth")
    print("PASS parent’s schedule updates", flush=True)
    grandma.goto(url + "/review")
    summary = grandma.get_by_role("textbox", name="Update for the family")
    expect(summary).to_have_value(re.compile("5:00 PM Make art at home"))
    print("PASS parent’s calendar and review", flush=True)
    if follow_clock:
        grandma.goto(url + "/prepare")
        switch("^Carer")
        expect(button(grandma, "^Make art at home")).to_be_visible()
        reminder = grandma.get_by_label("Care reminder", exact=True)
        shown = False
        for minute in (1, 25, 55, 85, 99, 100, 101, 102, 110, 114, 115, 117):
            while monotonic() - start < minute * 60:
                grandma.wait_for_timeout(min(10000, max(50, (minute * 60 - monotonic() + start) * 1000)))
            current = reminder.all_inner_texts()
            print(minute, current, flush=True)
            if any("Medication reminder" in s and "6:00 PM" in s for s in current):
                shown = True
        assert shown, "The open carer visit missed the advance reminder"
        expect(button(grandma, "^Record Baclofen").first).to_be_visible()
        print("PASS advance reminder during the same visit, intake unconfirmed", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw, visit(apple="--apple" in sys.argv) as site:
        story(pw.webkit.launch(), site, "--follow-clock" in sys.argv)
