"""Exercise the real reminder job with a fictional visit just before the 6 PM entry."""
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit


def exercise(browser, site, role, width):
    page = login(browser, role, site)
    page.set_viewport_size({"width": width, "height": 820})
    banner = page.get_by_label("Care reminder", exact=True)
    # The first server tick runs five seconds after startup. The open page must pick it up.
    expect(banner).to_contain_text("Medication reminder", timeout=50_000)
    expect(banner).to_contain_text("6:00 PM")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    button(banner, "Medication reminder").click()
    expect(banner).to_contain_text("documented instructions")
    expect(banner).to_contain_text("All About Me")
    if role == "Parent":
        expect(banner).to_contain_text("Another carer is assigned")
        page.get_by_role("link", name="Full calendar").click()
        expect(banner).to_be_visible()
        page.get_by_role("link", name="Back to Today").click()
    page.locator("main").evaluate("el => el.scrollTop = el.scrollHeight")
    expect(banner).to_be_in_viewport()
    button(banner, "Dismiss reminder").click()
    expect(page.get_by_text("Medication reminder", exact=True)).to_have_count(0)
    page.reload()
    expect(button(page, "^Record Baclofen").first).to_be_visible()
    expect(page.get_by_text("Medication reminder", exact=True)).to_have_count(0)
    print("PASS advance alert, source, scrolling and dismissal without recording a dose", role)


if __name__ == "__main__":
    with sync_playwright() as pw, visit("17:50") as site:
        exercise(pw.chromium.launch(), site, "Parent", 1360)
        exercise(pw.webkit.launch(), site, "Carer", 375)
