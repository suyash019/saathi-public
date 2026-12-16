"""Ordinary family chat in a local fictional visit. Pass --apple on a supported Mac."""
import re
import sys
from playwright.sync_api import expect, sync_playwright
from linked_visits import login, visit


def exercise(browser, url, width, apple):
    page = login(browser, "Carer", url)
    page.set_viewport_size({"width": width, "height": 855})
    chat = page.locator(".pd-chat")
    draft = page.get_by_label("Ask about this visit", exact=True)
    mode = page.locator(".pd-chat-mode")
    expect(mode).to_contain_text("On-device AI configured" if apple else "Model offline")
    if not apple:
        expect(mode.locator(".text-danger")).to_have_text("Model offline")
    draft.fill("How are you?")
    draft.press("Enter")
    expect(chat).to_contain_text("Thanks for asking")
    expect(chat).to_contain_text("Built-in reply")
    draft.fill("Are you online?")
    draft.press("Enter")
    expect(chat).to_contain_text("On-device AI is configured" if apple else "I can still check shared notes")
    for question, reply in [
        ("How can Saathi help?", "I can check family notes"),
        ("Why is this app terrible?", "What went wrong?"),
        ("This is wrong, when is Lena’s call?", "4:30 PM"),
    ]:
        draft.fill(question)
        draft.press("Enter")
        expect(chat).to_contain_text(reply)
    draft.fill("how is Timmy doing today")
    draft.press("Enter")
    expect(chat).to_contain_text(re.compile("laughed|tired|slept badly"), timeout=25000)
    expect(chat).not_to_contain_text("anything about doing")
    source = "On-device AI" if apple else "Model offline. Checked family records."
    expect(chat).to_contain_text(source)
    if not apple:
        notices = chat.locator('[role="status"].text-danger')
        expect(notices.last).to_have_text(source)
        expect(notices.first).to_have_text("Model offline. Using built-in help.")
        expect(notices.filter(has_text="Using the calendar")).to_have_count(1)
    chat.get_by_role("button", name="Why / sources").last.click()
    expect(chat).to_contain_text("Sources")
    draft.fill("what are all items on the docket for today")
    draft.press("Enter")
    agenda = chat.get_by_label("Daily agenda")
    expect(agenda.get_by_role("listitem")).to_have_count(10)
    for item in ["School bus", "Park with Ruth", "Bath (shower chair)"]:
        expect(agenda).to_contain_text(item)
    draft.fill("What’s on the calendar at 5 PM today?")
    draft.press("Enter")
    expect(chat).to_contain_text("Park with Ruth is at 5:00 PM")
    draft.fill("Gupi poopi, or noopi scoopi?")
    draft.press("Enter")
    expect(chat).to_contain_text("What are you deciding between?")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.reload()
    page.get_by_role("button", name="Resume conversation").click()
    expect(chat).to_contain_text(source)
    expect(chat).to_contain_text("Built-in reply")
    expect(agenda).to_contain_text("Park with Ruth")
    print("PASS greeting, current notes, citations and saved reply sources", source, width)
    page.context.close()


if __name__ == "__main__":
    apple = "--apple" in sys.argv
    with sync_playwright() as pw, visit(apple=apple) as url:
        exercise(pw.chromium.launch(), url, 1280, apple)
        exercise(pw.webkit.launch(), url, 390, apple)
