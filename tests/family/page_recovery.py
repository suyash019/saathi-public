"""A fictional visit survives a missing page bundle during a deployment."""
import re

from playwright.sync_api import expect, sync_playwright
from linked_visits import ROOT, button, visit


def exercise(browser, url, width, *, outage=False):
    page = browser.new_page(viewport={"width": width, "height": 844}, service_workers="block")
    page.set_default_timeout(8000)
    # Reproduce a deployment. The open login page points to the old build.
    # Reloading the dashboard serves the current entry and new asset names.
    dist = ROOT / "web" / "dist"
    html = (dist / "index.html").read_text()
    entry = re.search(r'src="(/assets/index-[^"]+\.js)"', html).group(1)
    old_entry = "/assets/index-previous.js"
    stale = re.sub(r"SchedulePage-[\w-]+\.js", "SchedulePage-previous.js", (dist / entry[1:]).read_text())
    if not outage:
        page.route(url + "/login", lambda route: route.fulfill(
            content_type="text/html", body=html.replace(entry, old_entry)))
        page.route(url + old_entry, lambda route: route.fulfill(
            content_type="text/javascript", body=stale))
    failed = []

    def missing(route):
        failed.append(route.request.url)
        route.fulfill(status=404, content_type="text/plain", body="Missing page bundle")

    page.route(url + "/assets/SchedulePage-*.js" if outage else url + "/assets/SchedulePage-previous.js", missing)
    logins = []
    page.context.on("request", lambda r: logins.append(r.url) if r.url.endswith("/api/auth/login") else None)
    page.goto(url + "/login")
    button(page, "^Carer$").click()
    expect(page.get_by_role("alert")).to_contain_text("Saathi couldn’t open this page")
    assert len(failed) == 1
    with page.expect_navigation():
        button(page, "^Reload Saathi$").click()
    if outage:
        # If the file still isn't available the user can get back to the
        # profile picker. Neither action resubmits the login or resets a visit.
        expect(page.get_by_role("alert")).to_contain_text("Saathi couldn’t open this page")
        page.get_by_role("link", name="Back to sign in").click()
        expect(button(page, "^Parent$")).to_be_visible()
        expect(page.get_by_text("Switch roles to see the same family’s day.")).to_be_visible()
    else:
        expect(page.get_by_label("Ask about this visit", exact=True)).to_be_visible()
        expect(page.get_by_text("Park with Ruth", exact=True).first).to_be_visible()
    assert len(logins) == 1
    print("PASS recovered without another login", width, "profile picker" if outage else "new build")
    page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw, visit() as url:
        for engine, width in [(pw.chromium, 1280), (pw.webkit, 390)]:
            browser = engine.launch()
            exercise(browser, url, width)
            exercise(browser, url, width, outage=True)
            browser.close()
