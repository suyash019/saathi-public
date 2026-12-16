"""Opt-in macOS integration. A fictional question goes through real OCR, STT and TTS."""
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
import sys
from playwright.sync_api import sync_playwright, expect

def check(pw, url, tmp):
    assert urlparse(url).hostname == "127.0.0.1"
    wav = Path(tmp) / "speech.wav"
    run(["say","-o",str(wav),"--file-format=WAVE","--data-format=LEI16@16000",
         "Ruth cannot take us to the park today. What can we do instead?"],check=True)
    browser = pw.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", f"--use-file-for-fake-audio-capture={wav}%noloop"])
    page = browser.new_page(viewport={"width":390,"height":844})
    page.set_default_timeout(15000)
    page.set_content('<p style="width:360px;font:32px Arial;padding:12px">What was the new word on his talker?</p>')
    photo = page.locator("p").screenshot()
    # Observe actual playback. Chromium may omit a no-store audio body from DevTools.
    page.add_init_script("""{
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function(...args) {
        this.addEventListener('playing',()=>{window.spokenMedia=this;},{once:true});
        return play.apply(this,args);
      };
    }""")
    page.goto(url+"/login")
    page.get_by_role("button",name="Carer").click()
    chat=page.locator(".pd-ask")
    draft=chat.get_by_label("Ask about this visit",exact=True)
    expect(chat).to_contain_text("On-device AI",timeout=15000)
    draft.fill("hellop")
    draft.press("Enter")
    expect(chat).to_contain_text("How can I help today?")
    draft.fill("Hi, what's next?")
    draft.press("Enter")
    expect(chat).to_contain_text("4:30 PM")
    print("PASS greeting and current plan",flush=True)
    chat.get_by_label("Photo of printed text").set_input_files({"name":"note.png","mimeType":"image/png","buffer":photo})
    review=chat.get_by_label("Edit photo text")
    expect(review).to_be_visible(timeout=15000)
    assert "new word" in review.input_value().lower(),review.input_value()
    expect(draft).to_have_value("")
    chat.get_by_role("button",name="Add to question").click()
    assert "talker" in draft.input_value().lower()
    draft.press("Enter")
    expect(chat.locator(".pd-chat")).to_contain_text("more",timeout=20000)
    sources = chat.get_by_role("button",name="Why / sources").last
    sources.click()
    expect(chat.locator(".pd-chat")).to_contain_text("On-device AI")
    sources.click()
    print("PASS photo to editable question and grounded Apple answer",flush=True)
    draft.fill("What can you tell me about Timmy? Hello?")
    draft.press("Enter")
    expect(chat.locator(".pd-chat")).to_contain_text("thumbs-up")
    expect(chat.locator(".pd-chat")).to_contain_text("noise-cancelling")
    print("PASS profile overview with the on-device model enabled",flush=True)
    draft.fill("is timmy friendly")
    draft.press("Enter")
    expect(chat.locator(".pd-chat")).to_contain_text("notes don’t say whether Timmy is friendly")
    expect(chat.locator(".pd-chat")).to_contain_text("10 seconds")
    expect(chat.locator(".pd-chat")).not_to_contain_text("Check with Michelle")
    print("PASS unsupported trait, sourced cue, no unsolicited draft",flush=True)
    chat.get_by_role("button",name="Dictate a question").click()
    stop=chat.get_by_role("button",name="Stop recording and review")
    expect(stop).to_be_visible()
    page.wait_for_timeout(4600)  # play the synthetic recording through the capture device
    stop.click()
    expect(chat).to_contain_text("Check the words",timeout=20000)
    print("Recorded words",draft.input_value(),flush=True)
    assert "park" in draft.input_value().lower()
    expect(chat.locator(".pd-chat")).not_to_contain_text("5:55 PM")
    draft.fill("Ruth can’t take us to the park today.")
    with page.expect_response("**/api/speech/synthesize",timeout=20000) as response:
        chat.get_by_role("button",name="Send question").click()
    expect(chat.locator(".pd-chat")).to_contain_text("5:55 PM")
    audio=response.value
    assert audio.ok and audio.headers.get("content-type")=="audio/wav",audio.headers
    page.wait_for_function("window.spokenMedia?.duration > 2 && window.spokenMedia.currentTime > 0.2",timeout=8000)
    print("Spoken reply length",page.evaluate("window.spokenMedia.duration"),flush=True)
    print("PASS recorded speech, transcript correction, visual choices and spoken reply",flush=True)
    assert not page.evaluate("document.documentElement.scrollWidth > innerWidth")
    browser.close()

if __name__=="__main__":
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        check(pw,sys.argv[1],tmp)
