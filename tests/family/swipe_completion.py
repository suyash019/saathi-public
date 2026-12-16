"""Run against a fixture preview build. Each scenario gets a disposable visit."""
import re

from playwright.sync_api import expect, sync_playwright

from linked_visits import button, visit


def point(row):
    row.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
    box = row.bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def drag(page, row, dx, dy=0):
    x, y = point(row)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + dy, steps=8)
    page.mouse.up()


def touch(page, row, cancel=False):
    session = page.context.new_cdp_session(page)
    x, y = point(row)

    def send(event, points):
        session.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": points})

    send("touchStart", [{"x": x, "y": y}])
    for dx in range(10, 101, 10):
        send("touchMove", [{"x": x + dx, "y": y}])
    send("touchCancel" if cancel else "touchEnd", [])
    session.detach()


def exercise(browser, role, mobile):
    # Keep the pharmacy call open and the 4 PM stretches inside the 30-minute completion window.
    with visit("15:35") as url:
        page = browser.new_page(viewport={"width": 375 if mobile else 1200, "height": 780}, has_touch=mobile, service_workers="block")
        page.set_default_timeout(8000)
        changes, errors = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: changes.append(r.url.split("/")[-1])
                if re.search(r"/tools/(uncomplete_task|complete_task|record_medication_status)$", r.url) else None)
        page.goto(url)
        button(page, role).click()
        rows = page.locator(".swipe-task")
        activity = rows.filter(has_text="Leg stretches")
        check = activity.get_by_role("checkbox")
        expect(check).not_to_be_checked()
        before = rows.locator("strong").all_text_contents()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        drag(page, activity, 30)
        drag(page, activity, 80, 110)
        if mobile:
            touch(page, activity, cancel=True)
        expect(page.get_by_role("dialog")).to_have_count(0)
        expect(check).not_to_be_checked()
        assert not changes

        if mobile:
            touch(page, activity)
        else:
            drag(page, activity, -96)
        expect(check).to_be_checked()
        expect(activity.locator("strong")).to_have_css("text-decoration-line", "line-through")
        expect(page.get_by_role("dialog")).to_have_count(0)
        assert changes == ["complete_task"]
        page.reload()
        expect(check).to_be_checked()
        expect(rows.locator("strong")).to_have_text(before)
        check.press("Space")
        expect(check).not_to_be_checked()
        check.click()
        expect(check).to_be_checked()
        drag(page, activity, 96)
        expect(check).not_to_be_checked()
        assert changes == ["complete_task", "uncomplete_task"] * 2

        med = rows.filter(has=button(page, "^Record Baclofen")).first
        drag(page, med, 96)
        expect(page.get_by_role("dialog")).to_contain_text("Baclofen")
        assert len(changes) == 4
        button(page, "Close task details").click()
        activity.locator("strong").click()
        expect(page.get_by_role("dialog")).to_contain_text("Leg stretches")
        button(page, "Close task details").click()

        page.route("**/tools/complete_task", lambda r: r.fulfill(
            status=422, json={"error": {"message": "Could not save this activity"}}), times=1)
        with page.expect_response("**/tools/complete_task") as rejected:
            drag(page, activity, 96)
        assert rejected.value.status == 422
        expect(page.get_by_text("Could not save this activity", exact=True)).to_be_visible()
        expect(check).not_to_be_checked()
        expect(check).to_be_enabled()
        assert not errors, errors
        page.close()

    # Isolate the deadline scenario so rapid reloads stay within the API request budget.
    with visit("15:35") as url:
        page = browser.new_page(viewport={"width": 375 if mobile else 1200, "height": 780}, has_touch=mobile, service_workers="block")
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url)
        button(page, role).click()
        rows = page.locator(".swipe-task")
        # The shift API drops open deadlines once completed. Keep their place on reload.
        pharmacy = rows.filter(has_text="Call Maple Street Pharmacy")
        deadline = pharmacy.locator("time").get_attribute("datetime")
        before = rows.locator("strong").all_text_contents()
        pharmacy.get_by_role("checkbox").click()
        expect(pharmacy.get_by_role("checkbox")).to_be_checked()
        page.reload()
        expect(pharmacy.get_by_role("checkbox")).to_be_checked()
        expect(pharmacy.locator("time")).to_have_attribute("datetime", deadline)
        expect(rows.locator("strong")).to_have_text(before)
        assert not errors, errors
        print("PASS", role, browser.browser_type.name, "completion, reload, undo, medication details and rejected change")


if __name__ == "__main__":
    with sync_playwright() as pw:
        exercise(pw.chromium.launch(), "Parent", True)
        exercise(pw.webkit.launch(), "Carer", False)
