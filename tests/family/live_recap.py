"""Linked fictional family, two parent tabs and a carer. Clipboard writes stay in the test page."""
import re
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit

CLIPBOARD = """
window.copies = [];
Object.defineProperty(navigator, "clipboard", { value: {
    write: async ([item]) => {
        const value = await item.getType("text/plain");
        window.copies.push(await value.text());
    },
    writeText: async text => window.copies.push(text)
}});
"""


def exercise(browser, url, approve):
    mom = login(browser.new_context(), "Parent", url)
    expect(mom.locator(".pd-plan")).to_contain_text("Park with Ruth")
    grandma = login(browser, "Carer", url)
    review = mom.context.new_page()
    review.add_init_script(CLIPBOARD)
    errors = []
    review.on("pageerror", lambda e: errors.append(str(e)))
    review.goto(url + "/review")
    box = review.get_by_role("textbox", name="Update for the family")
    expect(box).to_have_value(re.compile("Park with Ruth"))
    # Check that an already-open recap refreshes without a reload or manual refresh.
    button(grandma, "^Full chat & voice$").click()
    panel = grandma.locator("#assistant-panel")
    q = panel.locator("#assistant-input")
    q.fill("Please schedule a 10-minute call with Nani at 7:40 PM.")
    q.press("Enter")
    expect(panel.get_by_text("Waiting for parent review")).to_be_visible()
    expect(box).to_have_value(re.compile("Pending approval"), timeout=22000)
    decision = button(mom, "^Approve$" if approve else "^Turn down$")
    expect(decision).to_be_visible(timeout=22000)
    decision.click()
    expect(decision).to_have_count(0)
    copy = button(review, "^Copy$")
    if approve:
        expect(box).not_to_have_value(re.compile("Pending approval"), timeout=22000)
        expect(box).to_have_value(re.compile("call with Nani", re.I))
    else:
        # The server has changed but the tab still shows a pending proposal.
        expect(box).to_have_value(re.compile("Pending approval"))
        copy.click()
        expect(review.get_by_text("The update changed.", exact=False)).to_be_visible()
        assert review.evaluate("window.copies") == []
        expect(box).not_to_have_value(re.compile("Pending approval|call with Nani", re.I))
    copy.click()
    expect(button(review, "^Copied$")).to_be_visible()
    assert review.evaluate("window.copies") == [box.input_value()]
    assert not errors, errors
    print("PASS open review, current copy after", "approval" if approve else "decline")


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine, approve in [(pw.chromium, False), (pw.webkit, True)]:
            with visit(linked=True) as site:
                browser = engine.launch()
                exercise(browser, site, approve)
                browser.close()
