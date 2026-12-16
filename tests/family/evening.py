"""Check a late fictional visit once the missed-activity job has run."""
from time import monotonic

from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit


def check(browser, url, boot):
    page = login(browser, "Carer", url)
    page.set_viewport_size({"width": 390, "height": 844})
    expect(page.get_by_role("heading", name="This evening")).to_be_visible()
    # The local service runs the first scheduled job five seconds after startup.
    page.wait_for_timeout(max(0, 7000 - (monotonic() - boot) * 1000))
    page.reload()
    button(page, "Earlier activities").click()
    missed = page.locator(".cc-timeline .is-missed")
    expect(missed.filter(has_text="Maple Street")).to_contain_text("Deadline passed")
    expect(missed.filter(has_text="Dinner")).to_contain_text("Not checked off")
    expect(missed.filter(has_text="tablet")).to_contain_text("No status recorded")
    for width in (320, 375, 390, 434, 768, 1200):
        page.set_viewport_size({"width": width, "height": 844})
        sizes = missed.evaluate_all("""rows => rows.map(row => {
            const title = row.querySelector('.cc-copy strong');
            const control = row.querySelector('.swipe-check');
            return [title.offsetWidth, title.offsetHeight, control.offsetWidth, control.offsetHeight];
        })""")
        for title_width, height, control_width, control_height in sizes:
            assert title_width >= 120 and height <= 90, (width, sizes)
            assert min(control_width, control_height) >= 44, (width, sizes)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
    print("PASS missed activities, readable titles and controls at six widths")

    chat = page.locator(".pd-chat")
    question = page.get_by_label("Ask about this visit", exact=True)
    question.fill("tell me anbout timmy")
    question.press("Enter")
    for phrase in ("Timmy Miller", "thumbs-up", "headphones"):
        expect(chat).to_contain_text(phrase, timeout=10000)
    chat.get_by_role("button", name="Why / sources").last.click()
    expect(chat).to_contain_text("From the notes")
    expect(chat).to_contain_text("All About Me: Timmy, p. 1")
    print("PASS sourced child introduction after the visit ended")
    page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw, visit("20:20", linked=True) as url:
        boot = monotonic()
        for engine in (pw.webkit, pw.chromium):
            browser = engine.launch()
            check(browser, url, boot)
            browser.close()
