"""Run against a disposable local fixture server built with VITE_FIXTURE_PREVIEW=true."""
import re
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

def check(browser, url, width):
    def visitor():
        page = browser.new_page(viewport={"width": width, "height": 900})
        page.set_default_timeout(9000)
        # Deterministic browser speech doubles, no microphone or external provider.
        page.add_init_script("""
          window.spoken = [];
          window.SpeechRecognition = class {
            start() { setTimeout(() => {
              this.onresult({resultIndex:0,results:[{isFinal:false,0:{transcript:"Ruth cancel"}}]});
              this.onend();
            }, 20); }
            stop() {} abort() {}
          };
          window.SpeechSynthesisUtterance = class {constructor(text) {this.text=text;}};
          Object.defineProperty(window, "speechSynthesis", {value:{
            speak(u){ window.spoken.push(u.text); u.onend?.(); },
            cancel(){}, getVoices(){return []}, addEventListener(){}, removeEventListener(){}
          }});
        """)
        page.goto(url + "/login")
        page.get_by_role("button", name="Carer").click()
        expect(page.get_by_label("Ask about this visit", exact=True)).to_be_visible()
        return page
    g = visitor()
    b = visitor()
    def ask(page, msg, want):
        q = page.get_by_label("Ask about this visit", exact=True)
        q.fill(msg)
        q.press("Enter")
        expect(page.locator(".pd-chat")).to_contain_text(want)
    ask(g,"is timmy friendly","10 seconds")
    answer = g.locator(".pd-chat")
    expect(answer).to_contain_text("notes don’t say whether Timmy is friendly")
    expect(answer).not_to_contain_text("Check with Michelle")
    expect(answer).not_to_contain_text("Record lookup")
    expect(answer).not_to_contain_text("didn't answer this one")
    sources = answer.get_by_role("button",name="Why / sources").last
    sources.click()
    expect(answer).to_contain_text("All About Me")
    sources.click()
    ask(g,"Ruth cancelled what do we do","5:55 PM")
    ask(g,"Why not the arts centre?","43 min there")
    ask(g,"How does Timmy say yes?","thumbs-up")
    ask(g,"He picked art","Confirm Art at home instead")
    choice = g.locator(".pd-chat").get_by_role("listitem").filter(has_text="Make art at home").last
    for box in choice.get_by_role("checkbox").all():
        box.check()
    choice.get_by_role("button",name="Confirm Art at home instead").click()
    expect(g.locator(".pd-chat")).to_contain_text("Plan updated")
    g.get_by_role("link",name="Saathi home").click()
    g.get_by_role("button",name="Parent", exact=True).click()
    expect(g.locator(".pd-plan")).to_contain_text("Make art at home")
    expect(g.get_by_role("button",name="Resume conversation")).to_have_count(0)
    b.reload()
    expect(b.get_by_role("button",name=re.compile("^Park with Ruth"))).to_be_visible()
    expect(b.get_by_role("button",name="Resume conversation")).to_have_count(0)
    b.get_by_role("button",name="Full chat & voice").click()
    panel = b.locator("#assistant-panel")
    panel.get_by_role("radio",name="Voice").click()
    expect(panel.get_by_role("button",name="Tap to talk")).to_be_visible()
    panel.get_by_role("button",name="Tap to talk").click()
    review = panel.get_by_label("Review voice message")
    expect(review).to_have_value("Ruth cancel")
    expect(panel).to_contain_text("only caught part")
    expect(panel).to_contain_text("especially names and times")
    review.fill("")
    expect(review).to_be_editable()
    expect(panel.get_by_role("button", name="Send", exact=True)).to_be_disabled()
    review.fill("Bruce cancelled today")
    review.press("Enter")
    expect(review).to_have_value("Bruce cancelled today\n")
    panel.get_by_role("button", name="Discard", exact=True).click()
    expect(review).to_have_count(0)
    expect(panel).not_to_contain_text("only caught part")
    panel.get_by_role("button",name="Tap to talk").click()
    expect(review).to_have_value("Ruth cancel")
    review.fill("Ruth cancelled today")
    panel.get_by_role("button", name="Send", exact=True).click()
    expect(panel).to_contain_text("5:55 PM")
    b.wait_for_function("window.spoken.length > 0")
    assert b.evaluate("window.spoken.length === 1 && window.spoken[0].includes('Ruth') && window.spoken[0].includes('five fifty five PM')")
    panel.get_by_role("radio",name="Text").click()
    panel.locator("#assistant-input").fill("Can Timmy eat sardines?")
    panel.locator("#assistant-input").press("Enter")
    expect(panel).to_contain_text("fish")
    g.goto(url+"/family")
    g.get_by_role("link", name="Ask about Home-School Note").click()
    expect(g.get_by_text("Only these records · Home-School Note")).to_be_visible()
    g.goto(url+"/documents")
    pick = g.get_by_role("checkbox",name=re.compile("Select .*School",re.I)).first
    pick.click()
    expect(pick).to_be_checked()
    tab = g.get_by_role("button",name="Ask selected (1)")
    if tab.is_visible():
        tab.click()
    box = g.get_by_label("Ask about these records",exact=True)
    box.fill("What did school say about swimming?")
    box.press("Enter")
    expect(g.locator(".cc-records .pd-chat")).to_contain_text(re.compile("tired by 2",re.I))
    g.locator(".cc-records").get_by_role("button",name="Full chat & voice").click()
    expect(g.locator("#assistant-panel")).to_contain_text("Only 1 selected record")
    assert not g.evaluate("document.documentElement.scrollWidth > innerWidth")
    print("PASS",browser.browser_type.name,width,flush=True)
    g.close()
    b.close()

if __name__ == "__main__":
    from linked_visits import visit
    target = sys.argv[1] if len(sys.argv) > 1 else None
    if target and urlparse(target).hostname not in ("localhost", "127.0.0.1"):
        raise ValueError("Use a disposable local fixture server.")
    with sync_playwright() as pw:
        for engine, width in [(pw.chromium,1280), (pw.webkit,390)]:
            if len(sys.argv) > 2 and sys.argv[2] != engine.name:
                continue
            browser = engine.launch()
            if target:
                check(browser, target, width)
            else:
                with visit() as url:
                    check(browser, url, width)
            browser.close()
