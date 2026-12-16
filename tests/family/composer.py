"""A delayed history load or a failed local send must not swallow an editable message."""
import re
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, visit


def exercise(browser, url, width):
    page = browser.new_page(viewport={"width": width, "height": 840}, service_workers="block")
    page.set_default_timeout(10000)
    loading = []
    held = []
    submissions = []
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def history(route):
        if not loading:
            loading.append(route)
        else:
            route.continue_()

    def submit(route):
        submissions.append(route.request.post_data_json["text"])
        if len(submissions) in (2, 3):
            held.append(route)
        else:
            route.continue_()

    def fail(route):
        route.fulfill(status=503, json={"error": {"code": "temporarily_unavailable", "message": "Connection interrupted."}})

    page.route("**/assistant/conversation*", history)
    page.route("**/assistant/messages", submit)
    page.goto(url)
    button(page, "^Carer$").click()
    button(page, "^Full chat & voice$").click()
    panel = page.locator("#assistant-panel")
    question = panel.locator("#assistant-input")
    first = "Please schedule a 10-minute call with Nani at 7:40 PM."
    question.fill(first)
    question.press("Enter")
    expect(question).to_have_value("")
    assert loading and not submissions
    loading[0].continue_()
    expect(panel.get_by_text("Waiting for parent review")).to_be_visible()
    expect(button(panel, "^Approve$")).to_have_count(0)
    assert submissions == [first]

    # The default composer limit comes from the server. Preserve even a long paste.
    long_text = "a" * 1613
    question.fill(long_text)
    question.press("Enter")
    expect(question).to_have_value(long_text)
    expect(panel).to_contain_text("113 over the limit")
    expect(button(panel, "^Send message$")).to_be_disabled()
    assert submissions == [first]

    old = "How does Timmy say yes?"
    question.fill(old)
    with page.expect_request("**/assistant/messages"):
        question.press("Enter")
    expect(question).to_have_value("")
    fail(held[0])
    expect(question).to_have_value(old)
    expect(button(panel, "^Send message$")).to_be_enabled()
    button(panel, "Close assistant").last.click()
    inline = page.get_by_role("textbox", name="Ask about this visit")
    expect(inline).to_have_value(old)
    with page.expect_request("**/assistant/messages"):
        inline.press("Enter")
    later = "What did the school say?"
    inline.fill(later)
    fail(held[1])
    recover = button(page, "^Insert unsent message")
    expect(recover).to_be_visible()
    expect(inline).to_have_value(later)
    recover.click()
    expect(inline).to_have_value(old + "\n" + later)
    expect(recover).to_have_count(0)
    assert submissions == [first, old, old]
    inline.fill(old)
    inline.press("Enter")
    expect(page.get_by_role("log")).to_contain_text(re.compile("thumbs.up", re.I))
    assert submissions == [first, old, old, old]
    assert not errors, errors
    print("PASS delayed history, length feedback, recovery and explicit retry", width)
    page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw, visit() as url:
        exercise(pw.chromium.launch(), url, 1280)
        exercise(pw.webkit.launch(), url, 390)
