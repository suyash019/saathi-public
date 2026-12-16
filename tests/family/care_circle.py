"""Family sheets, records and caregiver interactions. Only run against disposable fixture builds."""
import re
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, login, visit


def exercise(browser, url, width):
    mom = login(browser, "Parent", url)
    errors = []
    mom.on("pageerror", lambda e: errors.append(str(e)))
    mom.set_viewport_size({"width": width, "height": 840})

    def switch(role):
        mom.get_by_role("link", name="Saathi home").click()
        button(mom, "^" + role + "$").click()
        mom.wait_for_url(url + ("/prepare" if role == "Parent" else "/"))
        # The URL changes before the new view and its styles finish loading.
        if role == "Parent":
            expect(mom.locator(".pd-plan")).to_be_visible()
        else:
            expect(button(mom, "^Park with Ruth")).to_be_visible()
        return mom
    expect(mom.locator(".pd-circle")).to_contain_text("Grandma")
    writes = []
    mom.on("request", lambda r: writes.append(r.method) if "/members/" in r.url and r.method in ("PATCH", "DELETE") else None)
    mom.get_by_role("link", name="Family & access").click()
    saved = mom.locator(".cc-saved").filter(has_text="Saved access")
    expect(saved).to_contain_text("All medical details")
    expect(mom.locator(".cc-members")).to_be_in_viewport()
    assert mom.locator(".cc-members").bounding_box()["height"] > 55
    preview = mom.locator(".cc-preview")
    dialog = mom.get_by_role("dialog")
    if preview.count():
        expect(preview).to_contain_text("Park with Ruth")
        mom.get_by_role("switch", name="Visit schedule").click()
        expect(preview).not_to_contain_text("Park with Ruth")
        expect(mom.get_by_role("switch", name="Approve routine activity changes")).to_be_disabled()
        mom.get_by_role("switch", name="Visit schedule").click()
        mom.get_by_role("switch", name="Family contacts").click()
        expect(preview).not_to_contain_text("Contacts")
        button(mom, "Shared records").click()
        dialog.get_by_role("checkbox", name=re.compile("Home-School")).check()
        button(mom, "^Cancel$").click()
        expect(preview).to_contain_text("No records selected")
        button(mom, "Shared records").click()
        dialog.get_by_role("checkbox", name=re.compile("Home-School")).check()
        button(mom, "^Use selected records$").click()
        if width < 761:
            button(mom, "^Preview$").click()
        expect(preview.get_by_text("Home-School Note", exact=True)).to_be_visible()
        expect(preview).not_to_contain_text("Update from Mom")
        if width < 761:
            button(mom, "^Access$").click()
        mom.locator('.cc-controls input[type=time]').fill("15:30")
        expect(preview).to_contain_text("Visit ended")
        expect(preview).not_to_contain_text("Home-School Note")
    else:
        # Private visits show actual shared records instead of a hypothetical preview.
        info = mom.locator(".cc-info")
        expect(info).to_contain_text("What Grandma can do")
        expect(info).to_contain_text("See the schedule")
        expect(info).to_contain_text("all records and future uploads")
        expect(info.get_by_role("link", name="Ask about Home-School Note")).to_be_visible()
        expect(info.get_by_role("link", name="Ask about Update from Mom")).to_be_visible()
    assert not writes
    button(mom, "^Add caregiver$").click()
    expect(dialog).to_be_visible()
    mom.keyboard.press("Escape")
    expect(dialog).not_to_be_visible()
    expect(saved).to_be_visible()
    mom.get_by_role("link", name="Done", exact=True).click()
    expect(mom).to_have_url(url + "/prepare")
    print("PASS family details, invitation and no access writes", width)

    mom.goto(url + "/documents")
    button(mom, "^School$").click()
    expect(mom.locator(".cc-document")).to_have_count(1)
    button(mom, "^Star Home-School").click()
    mom.reload()
    button(mom, "^Starred$").click()
    expect(mom.locator(".cc-document")).to_have_count(1)
    selection = mom.get_by_role("checkbox", name=re.compile("^Select Home-School"))
    selection.click()
    expect(selection).to_be_checked()
    if width < 761:
        button(mom, "^Ask selected").click()
    mom.get_by_text("Search passages", exact=True).click()
    search = mom.get_by_role("textbox", name="Search selected records")
    search.fill("swimming")
    search.press("Enter")
    expect(mom.locator(".cc-results .cc-match").first).to_be_visible()
    expect(mom.locator(".cc-results")).not_to_contain_text("Update from Mom")
    button(mom, "Clear selection for full chat").click()
    expect(mom.get_by_text("Only these records", exact=False)).to_have_count(0)
    expect(mom).not_to_have_url(re.compile("selected="))
    question = mom.get_by_role("textbox", name="Ask about these records")
    expect(button(mom, "What did school say")).to_have_count(0)
    question.fill("What did school say?")
    question.press("Enter")
    expect(mom.locator(".cc-ask .pd-chat")).to_contain_text(re.compile("swim|tired|music", re.I))
    if width < 761:
        button(mom, "^Library$").click()
    mom.locator(".cc-document a").first.click()
    expect(mom).to_have_url(re.compile("/documents/.+"))
    mom.go_back()
    button(mom, "^Add record$").click()
    expect(button(dialog, "^School email$")).to_have_count(0)
    button(dialog, "^Health PDF$").click()
    expect(dialog).to_contain_text("automatically")
    mom.keyboard.press("Escape")
    expect(mom.locator(".cc-library")).to_be_visible()
    print("PASS saved favourite, selected passages, library chat and original record", width)

    mom.get_by_role("link", name="Back to Today").click()
    grandma = switch("Carer")
    question = grandma.get_by_role("textbox", name="Ask about this visit")
    expect(button(grandma, "How does Timmy say no")).to_have_count(0)
    question.fill("How does Timmy say no?")
    question.press("Enter")
    expect(grandma.get_by_role("log", name="Conversation with Saathi")).to_contain_text(re.compile("turn|away", re.I))
    button(grandma, "^Change plan$").click()
    grandma.get_by_role("dialog").get_by_role("button", name="Park with Ruth").click()
    button(grandma, "^Show Timmy$").click()
    button(grandma, "^Neither$").click()
    expect(grandma.get_by_text("Neither selected.")).to_be_visible()
    grandma.keyboard.press("Escape")
    expect(button(grandma, "^Park with Ruth")).to_be_visible()
    grandma.get_by_role("link", name="Contacts", exact=True).first.click()
    expect(grandma.locator("#call")).to_contain_text("Michelle")
    grandma.goto(url + "/notes")
    grandma.locator("#log-text").fill("We made paper stars at the table.")
    button(grandma, "^Save note$").click()
    expect(grandma.get_by_text("Saved", exact=False).last).to_be_visible()
    expect(grandma.get_by_role("textbox", name="Update for the family")).to_have_value(re.compile("paper stars"))
    print("PASS visit chat, guided alternatives, contacts and recap", width)

    switch("Parent")
    mom.get_by_role("link", name="Family & access").click()
    button(mom, "^Manage saved access").click()
    dialog.get_by_label("Choose individually", exact=False).check()
    dialog.get_by_label("See medications", exact=False).uncheck()
    button(mom, "^Save$").click()
    expect(saved).to_contain_text("No medical documents")
    mom.get_by_role("link", name="Done", exact=True).click()
    switch("Carer")
    grandma.goto(url + "/documents")
    expect(grandma.locator("main")).to_contain_text("Records unavailable")
    expect(grandma.locator(".cc-document")).to_have_count(0)
    grandma.goto(url + "/")
    expect(button(grandma, "^Park with Ruth")).to_be_visible()
    switch("Parent")
    mom.get_by_role("link", name="Family & access").click()
    button(mom, "^Manage saved access").click()
    dialog.locator('input[type=datetime-local]').fill("2020-01-01T12:00")
    button(mom, "^Save$").click()
    expect(saved).to_contain_text("Access ended")
    expect(mom.locator(".cc-preview")).to_have_count(0)
    expect(mom.locator(".cc-info")).to_have_count(0)
    mom.get_by_role("link", name="Done", exact=True).click()
    mom.get_by_role("link", name="Saathi home").click()
    button(mom, "^Carer$").click()
    expect(grandma).to_have_url(re.compile("/(profiles|children|login)"))
    expect(button(grandma, "^Park with Ruth")).to_have_count(0)
    assert writes == ["PATCH", "PATCH"], writes
    assert not errors, errors
    print("PASS saved role changes, unavailable records and expired access", width)


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine, width in [(pw.chromium, 1360), (pw.webkit, 390)]:
            # Editing is only available in the private fixture. Switch roles
            # in the same browser so both views belong to the same family.
            with visit() as url:
                browser = engine.launch()
                exercise(browser, url, width)
                browser.close()
