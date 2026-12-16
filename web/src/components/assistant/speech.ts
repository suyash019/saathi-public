// Voice input and output for the assistant and the caregiver log.
//   provider 'google'  : MediaRecorder -> POST /api/speech/transcribe ; replies via POST /api/speech/synthesize
//   provider 'browser' : Web Speech API (SpeechRecognition + speechSynthesis)
// Server speech falls back to the browser APIs when the server answers 501/415.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api";

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const canRecord = () => typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function speechInputSupported(provider: string) {
  return ((provider === "google" || provider === "local") && canRecord()) || !!recognitionCtor();
}

// Decode the browser's native recording (WebM or MP4) into mono 16 kHz PCM for local Whisper.
export async function voiceWav(blob: Blob) {
  const context = new OfflineAudioContext(1, 1, 16000);
  const data = await context.decodeAudioData(await blob.arrayBuffer());
  const samples = data.getChannelData(0);
  const bytes = new ArrayBuffer(44 + 2 * samples.length);
  const view = new DataView(bytes);
  const label = (i:number, s:string) => { for (let k=0;k<s.length;k++) view.setUint8(i+k,s.charCodeAt(k)); };
  label(0,"RIFF"); view.setUint32(4,bytes.byteLength-8,true); label(8,"WAVEfmt ");
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
  view.setUint32(24,16000,true); view.setUint32(28,32000,true); view.setUint16(32,2,true);
  view.setUint16(34,16,true); label(36,"data"); view.setUint32(40,samples.length*2,true);
  for (let i=0;i<samples.length;i++) view.setInt16(44+2*i,Math.max(-1,Math.min(1,samples[i]))*32767,true);
  return new Blob([bytes], {type:"audio/wav"});
}

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone permission was denied. Allow the microphone in your browser settings, or type instead.",
  "service-not-allowed": "Speech recognition is blocked in this browser. Please type instead.",
  "no-speech": "I didn't hear anything. Try again and speak after the tone.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs a network connection.",
};

/**
 * Push-to-talk speech input. start() begins listening; stop() ends it and delivers the final text
 * to onFinal. Browser recognition also ends by itself after a pause.
 */
export function useSpeechInput({ provider, onFinal, onPartial, lang = "en-US" }: { provider: string; onFinal: (text: string) => void; onPartial?: (text: string) => void; lang?: string }) {
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [serverOk, setServerOk] = useState(true);
  const recRef = useRef<Recognition | null>(null);
  const mediaRef = useRef<{ recorder: MediaRecorder; stream: MediaStream; chunks: Blob[] } | null>(null);
  const epoch = useRef(0);
  const partialRef = useRef(onPartial);
  partialRef.current = onPartial;
  const finalRef = useRef("");
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  const useServer = (provider === "google" || provider === "local") && serverOk && canRecord();
  const supported = useServer || !!recognitionCtor();

  const startBrowser = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError("Voice input isn't supported in this browser. Please type instead.");
      return;
    }
    const rec = new Ctor();
    let lastWords = "";
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    finalRef.current = "";
    rec.onresult = (e) => {
      let fin = "";
      let mid = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) fin += r[0].transcript;
        else mid += r[0].transcript;
      }
      finalRef.current = fin;
      lastWords = `${fin}${mid}`.trim();
      setInterim(lastWords);
    };
    rec.onerror = (e) => {
      if (e.error !== "aborted") setError(ERRORS[e.error] ?? "Voice input stopped unexpectedly. Please try again or type.");
    };
    rec.onend = () => {
      if (recRef.current !== rec) return;
      setListening(false);
      recRef.current = null;
      const text = finalRef.current.trim();
      setInterim("");
      if (text && text === lastWords) onFinalRef.current(text);
      else if (lastWords && partialRef.current) {
        partialRef.current(lastWords);
        setError("I only caught part of that. Check the words before sending.");
      } else if (text) onFinalRef.current(text);
      else setError(current => current || "I didn’t catch that. Please try again or type.");
    };
    recRef.current = rec;
    setError(null);
    setInterim("");
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
      setError("Voice input could not start. Please try again.");
    }
  }, [lang]);

  const startServer = useCallback(async () => {
    const recording = ++epoch.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recording !== epoch.current) { stream.getTracks().forEach(t => t.stop()); return; }
      const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
        if (!blob.size) return;
        setTranscribing(true);
        try {
          const fd = new FormData();
          fd.append("language", lang);
          if (provider === "local") fd.append("audio", await voiceWav(blob), "voice.wav");
          else fd.append("audio", blob, "voice.webm");
          if (recording !== epoch.current) return;
          const res = await fetch("/api/speech/transcribe", { method: "POST", body: fd, headers: { "x-requested-with": "caregiver-app" }, credentials: "same-origin" });
          const data = await res.json().catch(() => null);
          if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "http_error", data?.error?.message ?? "Transcription failed");
          if (recording !== epoch.current) return;
          const text = String(data?.text ?? "").trim();
          if (text) onFinalRef.current(text);
          else setError("I couldn't make out any words. Please try again.");
        } catch (e) {
          if (e instanceof ApiError && (e.status === 501 || e.status === 415)) {
            setServerOk(false);
            setError("Server transcription isn't available; switched to the browser's speech recognition. Please try again.");
          } else setError(e instanceof Error ? e.message : "Transcription failed. Please type instead.");
        } finally {
          setTranscribing(false);
        }
      };
      mediaRef.current = { recorder, stream, chunks };
      setError(null);
      setListening(true);
      recorder.start();
      // Safety stop: synchronous recognition accepts about a minute of audio.
      window.setTimeout(() => recorder.state === "recording" && recorder.stop(), 55_000);
    } catch {
      setListening(false);
      setError(ERRORS["not-allowed"]);
    }
  }, [lang,provider]);

  const start = useCallback(() => {
    if (listening || transcribing) return;
    if (useServer) void startServer();
    else startBrowser();
  }, [listening, transcribing, useServer, startServer, startBrowser]);

  const stop = useCallback(() => {
    if (recRef.current) recRef.current.stop();
    const m = mediaRef.current;
    if (m && m.recorder.state === "recording") m.recorder.stop();
    mediaRef.current = null;
  }, []);

  const cancel = useCallback(() => {
    epoch.current++;
    if (recRef.current) {
      finalRef.current = "";
      const rec = recRef.current;
      recRef.current = null;
      rec.abort();
    }
    const m = mediaRef.current;
    if (m) {
      m.recorder.onstop = null;
      if (m.recorder.state === "recording") m.recorder.stop();
      m.stream.getTracks().forEach((t) => t.stop());
    }
    mediaRef.current = null;
    setListening(false);
    setInterim("");
  }, []);

  useEffect(() => cancel, [cancel]);

  return { supported, listening, transcribing, interim, error, start, stop, cancel, clearError: () => setError(null), usingServer: useServer };
}

// ---------------------------------------------------------------- what "Listen" reads
const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty"];
const say = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);
/** "6:00 PM" -> "six PM", "4:30 PM" -> "four thirty PM", "5:05" -> "five oh five". */
function spokenTime(h: string, m: string, ap?: string) {
  const hour = Number(h);
  const min = Number(m);
  if (hour > 23 || min > 59) return `${h}:${m}${ap ? ` ${ap}` : ""}`;
  const minutes = min === 0 ? "" : min < 10 ? ` oh ${say(min)}` : ` ${say(min)}`;
  return `${say(hour % 12 || 12)}${minutes}${ap ? ` ${ap.replace(/\./g, "").toUpperCase()}` : ""}`;
}

/** Only the answer, as it should sound: no markdown, links, source labels or button prompts. */
export function speakable(text: string): string {
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:>|[-•*]|\d+\.)\s+/, "").trim())
    .filter((l) => l && !/^(?:say yes or no\.?|_?(?:offline safety mode|saathi's ai didn't answer)[^\n]*)$/i.test(l))
    // Each line is its own sentence; one that already ends in punctuation gets no extra full stop.
    .map((l) => (/[.!?:]["”_*)]*$/.test(l) ? l : `${l}.`))
    .join(" ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // [label](url) -> label
    .replace(/https?:\/\/\S+|www\.\S+/gi, "")
    .replace(/_?\((?:[^()]*\bp\.\s*\d+[^()]*|caregiver log|no source on file|[^()]*\b(?:note|calendar|profile|update|about me)[^()]*)\)_?/gi, "") // source labels
    .replace(/\b(\d{1,2}):(\d{2})\s*([AaPp]\.?[Mm]\.?)?/g, (_, h, m, ap) => spokenTime(h, m, ap))
    .replace(/[*_`#>|~]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/([.!?])(["”'])\s*\./g, "$1$2")
    .replace(/\s*(?:\.\s*){2,}/g, ". ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------- which voice
let voices: SpeechSynthesisVoice[] = [];
function loadVoices() {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  voices = window.speechSynthesis.getVoices();
}
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  loadVoices();
  // Chrome and Edge fill the list a moment after load.
  window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
}

// The family chose a warm female voice: these natural voices first, in this order (Edge names them
// e.g. "Microsoft Aria Online (Natural) - English (United States)").
const PREFERRED = ["aria", "jenny", "ava", "emma"];

/** The voice Listen uses: Aria, Jenny, Ava or Emma (natural), then any natural English voice, then Google US English (Chrome), then the default. */
export function pickVoice(list: SpeechSynthesisVoice[], lang = "en-US"): SpeechSynthesisVoice | undefined {
  const english = list.filter((v) => /^en\b|^en[-_]/i.test(v.lang));
  const sameLang = (v: SpeechSynthesisVoice) => v.lang.replace("_", "-").toLowerCase() === lang.toLowerCase();
  const natural = english.filter((v) => /natural|neural|online/i.test(v.name));
  const named = (n: string) => natural.find((v) => new RegExp(`\\b${n}\\b`, "i").test(v.name));
  return (
    PREFERRED.map(named).find(Boolean) ??
    natural.find(sameLang) ??
    natural[0] ??
    english.find((v) => /google us english/i.test(v.name)) ??
    english.find((v) => v.default && sameLang(v)) ??
    english.find(sameLang) ??
    undefined
  );
}

/** Spoken replies: server synthesis (google) or the browser's speechSynthesis. */
export function useSpeechOutput(provider: string, lang = "en-US") {
  const [speaking, setSpeaking] = useState(false);
  const generation = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const serverOk = useRef(true);

  const stop = useCallback(() => {
    generation.current++;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  const speakBrowser = useCallback(
    (text: string) => {
      if (!("speechSynthesis" in window)) return;
      const u = new SpeechSynthesisUtterance(text);
      if (!voices.length) loadVoices();
      const voice = pickVoice(voices, lang);
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? lang;
      // A touch slower than default sounds calmer and more natural; pitch stays normal.
      u.rate = 0.95;
      u.pitch = 1;
      u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false);
      setSpeaking(true);
      window.speechSynthesis.speak(u);
    },
    [lang],
  );

  const speak = useCallback(
    async (text: string) => {
      stop();
      const turn = generation.current;
      const clean = speakable(text).slice(0, 4500);
      if (!clean) return;
      if ((provider === "google" || provider === "local") && serverOk.current) {
        try {
          setSpeaking(true);
          const res = await fetch("/api/speech/synthesize", {
            method: "POST",
            headers: { "content-type": "application/json", "x-requested-with": "caregiver-app" },
            credentials: "same-origin",
            body: JSON.stringify({ text: clean, language: lang }),
          });
          if (res.status === 501) serverOk.current = false;
          if (!res.ok) throw new Error("synthesis failed");
          const blob = await res.blob();
          if (turn !== generation.current) return;
          const url = URL.createObjectURL(blob);
          urlRef.current = url;
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onended = () => { if (turn === generation.current) stop(); };
          await audio.play();
          return;
        } catch {
          if (turn !== generation.current) return;
          stop();
        }
      }
      speakBrowser(clean);
    },
    [provider, lang, stop, speakBrowser],
  );

  useEffect(() => stop, [stop]);
  const supported = (provider === "google" || provider === "local") || (typeof window !== "undefined" && "speechSynthesis" in window);
  return { speak, stop, speaking, supported };
}
