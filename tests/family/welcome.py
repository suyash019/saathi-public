"""Run against a fixture build. Hold one local request to inspect the real waiting state."""
from playwright.sync_api import expect, sync_playwright
from linked_visits import button, visit


def check_heads(canvas):
    # Both heads occupy the top third, separated by an empty centre. Measure
    # their silhouettes over a full pulse so rotating dots alone cannot pass.
    widths = canvas.evaluate("""async canvas => {
        const sample = document.createElement('canvas');
        sample.width = 160;
        sample.height = 105;
        const ctx = sample.getContext('2d', {willReadFrequently: true});
        const samples = [[], []];
        const start = performance.now();
        while (performance.now() - start < 2900) {
            ctx.clearRect(0, 0, 160, 105);
            ctx.drawImage(canvas, 0, 0, 160, 105);
            const pixels = ctx.getImageData(0, 0, 160, 37).data;
            for (const side of [0, 1]) {
                let left = 160, right = -1;
                for (let y = 0; y < 37; y++) {
                    for (let x = side * 80; x < (side + 1) * 80; x++) {
                        if (pixels[4 * (y * 160 + x) + 3] > 40) {
                            left = Math.min(left, x);
                            right = Math.max(right, x);
                        }
                    }
                }
                samples[side].push(right - left + 1);
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return samples;
    }""")
    for head in widths:
        assert min(head) > 15 and max(head) < 40, head
        assert max(head) - min(head) >= 3, head


def exercise(browser, url, width):
    page = browser.new_page(viewport={"width": width, "height": 844}, reduced_motion="reduce", service_workers="block")
    # Observe every document, including the fresh one used when changing roles.
    paths = []
    page.on("framenavigated", lambda frame: paths.append(frame.url) if frame == page.main_frame else None)
    page.goto(url + "/login")
    logo = page.get_by_role("img", name="Saathi", exact=True)
    expect(logo).to_be_visible()
    expect(logo.locator("img")).to_have_count(2)
    expect(logo.locator(".saathi-logo-mark")).to_have_attribute("src", "/icon.svg")
    expect(logo.locator(".saathi-wordmark")).to_have_attribute("src", "/saathi-wordmark.svg")
    expect(logo).to_have_text("")
    page.wait_for_function("Array.from(document.querySelectorAll('.saathi-logo img')).every(i => i.naturalWidth > 0)")
    headline = page.locator(".cover-title")
    expect(headline).to_contain_text("The confidence to step away.")
    expect(headline.locator("em")).to_have_text("The freedom to be you.")
    assert headline.evaluate("el => el.offsetHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    button(page, "Play animation").click()
    check_heads(page.locator(".care-ribbon canvas"))
    button(page, "Pause animation").click()
    expect(page.get_by_role("heading", name="Demo your profile")).to_be_visible()
    watch = page.locator(".cover-watch")
    expect(watch).to_be_visible()
    expect(watch).to_contain_text("See Saathi in action")
    expect(watch).to_contain_text("2 min")
    profiles = page.locator(".cover-personas").bounding_box()
    assert watch.bounding_box()["y"] >= profiles["y"] + profiles["height"] - 1
    expect(page.locator("video")).to_have_count(0)
    # Capture readiness when the dialog actually opens, before a fast local
    # download can hide a poster or empty-player flash from later assertions.
    page.evaluate("""() => {
        const dialog = document.querySelector(".cover-film");
        new MutationObserver(() => {
            if (dialog.open) {
                const video = dialog.querySelector("video");
                window.firstFilmFrame = Boolean(video && !video.poster && video.readyState >= 2);
            }
        }).observe(dialog, {attributes: true, attributeFilter: ["open"]});
    }""")
    watch.click()
    film = page.get_by_role("dialog", name="See Saathi in action")
    expect(film).to_be_visible()
    expect(film).to_contain_text("medication reminders appear inside Saathi")
    expect(film).to_contain_text("No texts are sent.")
    assert page.evaluate("window.firstFilmFrame")
    video = film.locator("video")
    expect(video).to_have_attribute("preload", "metadata")
    expect(video.locator("track")).to_have_attribute("kind", "captions")
    page.wait_for_function("""() => {
        const v = document.querySelector('video');
        return v && v.currentTime > 0 && v.videoWidth > 0 && v.textTracks[0]?.cues?.length > 0;
    }""", timeout=12000)
    assert 119 < video.evaluate("v => v.duration") < 121
    video.evaluate("v => { v.currentTime = 60; }")
    page.wait_for_function("() => { const v = document.querySelector('video'); return !v.seeking && v.currentTime >= 60 && v.readyState >= 2; }")
    page.keyboard.press("Escape")
    expect(film).not_to_be_visible()
    expect(page.locator("video")).to_have_count(0)
    watch.click()
    button(page, "^Close video$").click()
    expect(film).not_to_be_visible()

    # Catch transient full-page interstitials that a final URL assertion misses.
    page.evaluate("""() => {
        window.interstitials = [];
        window.watchEntry = new MutationObserver(() => {
            const text = document.body.innerText.trim();
            if (text === "Loading" || text.includes("Who are we planning for?"))
                window.interstitials.push(text);
        });
        window.watchEntry.observe(document.body, {childList: true, subtree: true});
    }""")
    button(page, "^Parent$").click()
    question = page.get_by_role("textbox", name="Ask Saathi about Timmy")
    expect(question).to_be_visible()
    assert page.evaluate("() => { window.watchEntry.disconnect(); return window.interstitials; }") == []
    question.fill("What did")
    button(page, "^Full chat & voice$").click()
    full = page.locator("#assistant-input")
    expect(full).to_have_value("What did")
    full.fill("What did school say?")
    page.keyboard.press("Escape")
    expect(question).to_have_value("What did school say?")
    sound = button(page, "Sound when Saathi starts thinking")
    expect(sound).to_have_count(0)
    mark = page.locator(".pd-chat .saathi-progress canvas")
    expect(mark).to_have_count(0)
    # Count actual Web Audio starts without replacing playback or its gesture rules.
    page.evaluate("""() => {
        window.taps = 0;
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (...args) {
            window.taps++;
            return start.apply(this, args);
        };
    }""")
    requests = []
    page.route("**/assistant/messages", lambda route: requests.append(route), times=1)
    with page.expect_request("**/assistant/messages"):
        question.press("Enter")
    expect(mark).to_be_visible()
    assert mark.evaluate("""canvas => {
        const mark = canvas.getBoundingClientRect();
        const chat = canvas.closest('.pd-chat').getBoundingClientRect();
        return mark.width >= 120 && Math.abs(mark.left + mark.width / 2 - chat.left - chat.width / 2) < 8;
    }""")
    assert page.evaluate("window.taps") == 0
    # A reduced-motion orb has visible particles and holds the same frame.
    assert mark.evaluate("""async canvas => {
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        const first = canvas.toDataURL();
        for (let frame = 0; frame < 8; frame++) await new Promise(requestAnimationFrame);
        return pixels.some(value => value > 0) && first === canvas.toDataURL();
    }""")
    page.emulate_media(reduced_motion="no-preference")
    check_heads(mark)
    assert len(requests) == 1
    requests[0].continue_()
    expect(mark).not_to_be_visible()
    expect(page.locator(".pd-chat")).to_contain_text("swim", ignore_case=True)
    expect(sound).to_have_count(0)
    question.fill("What did school say?")
    with page.expect_response("**/assistant/messages"):
        question.press("Enter")
    expect(mark).to_have_count(0)
    assert page.evaluate("window.taps") == 0
    # A fallback reply also embeds its suggested questions in the saved brief.
    question.fill("What's the capital of France?")
    with page.expect_response("**/assistant/messages"):
        question.press("Enter")
    thread = page.locator(".pd-chat")
    expect(thread).to_contain_text("I only know Timmy")
    expect(thread).not_to_contain_text("Did you mean one of these?")
    page.reload()
    button(page, "Resume conversation").click()
    expect(thread).to_contain_text("I only know Timmy")
    expect(thread).not_to_contain_text("Did you mean one of these?")
    expect(sound).to_have_count(0)
    expect(page.locator(".saathi-logo-header img[src='/icon.svg']").first).to_be_visible()
    expect(page.locator(".saathi-logo-header .saathi-wordmark").first).to_be_visible()
    home = page.get_by_role("link", name="Saathi home")
    home.click()
    expect(button(page, "^Parent$")).to_be_visible()
    button(page, r"^Carer$").click()
    expect(page.get_by_role("textbox", name="Ask about this visit")).to_have_value("")
    button(page, "^Full chat & voice$").click()
    panel = page.locator("#assistant-panel")
    expect(panel.locator("#assistant-input")).to_be_visible()
    expect(panel).not_to_contain_text("What's the capital of France?")
    page.keyboard.press("Escape")
    home.click()
    page.reload()
    button(page, "^Parent$").click()
    button(page, "Resume conversation").click()
    expect(thread).to_contain_text("I only know Timmy")
    assert not any(path.startswith(url + "/profiles") for path in paths), paths
    page.close()
    print("PASS profiles, film availability, shared drafts and silent thinking animation", width)


def reopen(browser, url, width):
    # Use a separate visit so this extra round trip has its own request budget.
    page = browser.new_page(viewport={"width": width, "height": 844}, reduced_motion="reduce", service_workers="block")
    page.goto(url + "/login")
    button(page, "^Parent$").click()
    expect(page.locator(".pd-plan")).to_be_visible()
    page.get_by_role("link", name="Saathi home").click()
    expect(button(page, "^Parent$")).to_be_visible()
    page.evaluate("window.sameDemo = true")
    button(page, "^Parent$").click()
    expect(page.locator(".pd-plan")).to_be_visible()
    assert page.evaluate("window.sameDemo === true")
    print("PASS reopening Parent without reloading", width)


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine, width in [(pw.chromium, 1360), (pw.webkit, 390)]:
            with visit() as site:
                browser = engine.launch()
                exercise(browser, site, width)
            with visit() as site:
                reopen(browser, site, width)
            browser.close()
