import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CirclePlay, X } from "lucide-react";
import garden from "./family-garden.webp";
import captions from "./saathi-demo.vtt?url&no-inline";

// Served by the API (server/routes/media.js) behind a per-connection limit, not from the static CDN.
const film = "/api/media/saathi-demo.mp4";

export default function DemoVideo() {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"idle" | "preparing" | "ready" | "failed">("idle");

  function start() {
    // Mount on demand and request playback within the original click on mobile.
    flushSync(() => setState("preparing"));
    const player = video.current;
    if (!player) return;
    void player.play().catch(() => {
      // If autoplay is blocked, buffer a frame and let the viewer press Play.
      player.preload = "auto";
    });
  }

  useEffect(() => {
    if (state !== "preparing") return;
    function cancel(event: KeyboardEvent) {
      if (event.key === "Escape") setState("idle");
    }
    window.addEventListener("keydown", cancel);
    const timeout = window.setTimeout(() => setState("failed"), 20000);
    return () => {
      window.removeEventListener("keydown", cancel);
      window.clearTimeout(timeout);
    };
  }, [state]);

  useLayoutEffect(() => {
    if ((state === "ready" || state === "failed") && !dialog.current?.open) {
      dialog.current?.showModal();
    }
  }, [state]);

  return <>
    <button type="button" className="cover-watch" aria-haspopup="dialog" aria-busy={state === "preparing"}
      onClick={state === "preparing" ? () => setState("idle") : start}>
      <CirclePlay size={22} aria-hidden />
      <span>See Saathi in action</span>
      <small>· 2 min</small>
      {state === "preparing" && <span className="sr-only">Preparing video. Press again to cancel.</span>}
    </button>
    <dialog className="cover-film" ref={dialog} aria-labelledby="film-title" onClose={() => setState("idle")}>
      <div className="cover-film-heading">
        <h2 id="film-title">See Saathi in action</h2>
        <button type="button" aria-label="Close video" onClick={() => dialog.current?.close()}><X size={20}/></button>
      </div>
      {state === "failed" ? (
        <div className="cover-poster">
          <img src={garden} alt="" />
          <p role="status">Playback unavailable. <a className="underline" href={film} download="Saathi-Demo.mp4">Download the video</a></p>
        </div>
      ) : state !== "idle" && (
        <video ref={video} controls playsInline preload="metadata" aria-label="Saathi family walkthrough" src={film}
          onCanPlay={() => setState("ready")} onError={() => setState("failed")}>
          <track default kind="captions" label="English" srcLang="en" src={captions} />
        </video>
      )}
      {state === "ready" && <p className="cover-film-note">In this demo, medication reminders appear inside Saathi. Keep the app open to see them. No texts are sent.</p>}
    </dialog>
  </>;
}
