"""Run the actual background job before checking the two linked roles and Review."""
import re
from time import monotonic
from playwright.sync_api import expect, sync_playwright
from linked_visits import login, visit


def check(parent_browser, carer_browser, start):
    with visit(start, linked=True) as site:
        boot = monotonic()
        mom = login(parent_browser, "Parent", site)
        carer = login(carer_browser, "Carer", site)
        carer.set_viewport_size({"width": 375, "height": 820})
        alert = mom.locator(".pd-alert").filter(has_text="Maple Street")
        call = carer.locator(".cc-task").filter(has_text="Maple Street")
        expect(alert).to_be_visible()
        expect(call).to_be_visible()
        # The first job runs five seconds after startup. Check persisted state after it runs.
        mom.wait_for_timeout(max(0, 6500 - (monotonic() - boot) * 1000))
        for page in (mom, carer):
            page.reload()
        expect(alert).to_be_visible()
        expect(call).to_be_visible()
        expect(alert).to_contain_text(re.compile(r"5:30\s*PM|17:30", re.I))
        expect(call).to_contain_text(re.compile(r"5:30\s*PM|17:30", re.I))
        for row in (call, alert):
            if start == "17:31":
                expect(row).to_contain_text("Deadline passed")
                expect(row).not_to_contain_text("min left")
            elif start == "17:21":
                expect(row).to_contain_text("Less than 10 min left")
            else:
                expect(row).not_to_contain_text(re.compile("Deadline passed|Less than|missed", re.I))
        assert carer.evaluate("document.documentElement.scrollWidth <= innerWidth")
        mom.get_by_text("Review the shared plan", exact=True).click()
        summary = mom.get_by_role("textbox", name="Update for the family")
        if start == "17:31":
            expect(alert).to_contain_text("No completion recorded")
            expect(summary).to_have_value(re.compile("Missed: Call Maple Street"))
        else:
            expect(summary).to_have_value(re.compile(r"Maple Street[^\n]*due by 5:30 PM"))
            expect(summary).not_to_have_value(re.compile("Missed: Call Maple Street"))
            if start == "17:21":
                expect(summary).to_have_value(re.compile("less than 10 min left"))
        print("PASS parent, carer and Review after the job", start)
        mom.context.close()
        carer.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch()
        webkit = pw.webkit.launch()
        for now in ("16:05", "17:19", "17:21", "17:31"):
            check(chromium, webkit, now)
