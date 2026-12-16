"""Public-demo semantics on loopback. Browser profiles are independent, roles share a visit."""
import re
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit


def exercise(browser, site, width):
    mom = login(browser, "Parent", site)
    mom.set_viewport_size({"width": width, "height": 830})
    expect(mom.locator(".pd-date")).to_contain_text(re.compile(r"Thursday, December 3.*(4:05|16:05)"))
    expect(mom.locator(".pd-plan")).to_contain_text("Park with Ruth")
    expect(mom.locator(".pd-alert")).to_contain_text("Maple Street")
    call = mom.locator(".swipe-task").filter(has_text="Maple Street").get_by_role("checkbox")
    call.click()
    expect(call).to_be_checked()
    expect(mom.locator(".pd-alert")).to_have_count(0)
    mom.reload()
    expect(call).to_be_checked()

    other = login(browser, "Parent", site)
    expect(other.locator(".pd-alert")).to_contain_text("Maple Street")
    expect(other.locator(".pd-plan")).to_contain_text("Park with Ruth")
    other.context.close()

    home = mom.get_by_role("link", name="Saathi home")
    home.click()
    button(mom, "^Carer$").click()
    carer_task = mom.locator(".cc-task").filter(has_text="Maple Street")
    expect(carer_task.get_by_role("checkbox")).to_be_checked()
    home.click()
    restart = button(mom, "^Start a fresh demo$")
    expect(restart).to_be_visible()
    assert mom.evaluate("document.documentElement.scrollWidth <= innerWidth")
    mom.once("dialog", lambda d: d.dismiss())
    restart.click()
    button(mom, "^Carer$").click()
    expect(carer_task.get_by_role("checkbox")).to_be_checked()
    home.click()
    mom.once("dialog", lambda d: d.accept())
    restart.click()
    expect(carer_task.get_by_role("checkbox")).to_be_visible()
    expect(carer_task.get_by_role("checkbox")).not_to_be_checked()
    expect(button(mom, "^Park with Ruth")).to_be_visible()
    print("PASS independent families, role switch, reload, cancel and fresh start", width)
    mom.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw, visit() as site:
        exercise(pw.chromium.launch(), site, 1360)
        exercise(pw.webkit.launch(), site, 375)
