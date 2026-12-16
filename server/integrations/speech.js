// Speech-to-text and text-to-speech.
//   google   Google Cloud Speech-to-Text v1 (speech:recognize) and Text-to-Speech v1 (text:synthesize)
//            over REST with GOOGLE_API_KEY (sent as the X-Goog-Api-Key header, never in the URL).
//   browser  No server speech: the web client uses the Web Speech API (SpeechRecognition and
//            speechSynthesis). Server endpoints answer 501 with a clear message.
// Voice and text go through the same assistant orchestrator and tool permissions.
import { config } from "../config.js";
import { AppError } from "../lib/util.js";

export const speechProvider = () => (config.speechProvider === "google" && config.google.apiKey ? "google" : "browser");

export function speechStatus() {
  const provider = speechProvider();
  return {
    provider,
    server_transcription: provider === "google",
    server_synthesis: provider === "google",
    note:
      provider === "google"
        ? "Google Cloud Speech is used for transcription and spoken replies."
        : "Using the browser's built-in speech recognition and synthesis (development mode; audio may be processed by the browser vendor).",
  };
}

export class SpeechNotConfiguredError extends AppError {
  constructor() {
    super(501, "speech_not_configured", "Server speech is not configured (SPEECH_PROVIDER=browser or no GOOGLE_API_KEY). The app uses the browser's built-in speech recognition and synthesis instead.");
  }
}

/** Map a MediaRecorder mime type to a Speech-to-Text v1 encoding. */
export function encodingFor(mimeType) {
  const m = String(mimeType ?? "").toLowerCase();
  if (m.includes("webm")) return { encoding: "WEBM_OPUS", sampleRateHertz: 48000 };
  if (m.includes("ogg")) return { encoding: "OGG_OPUS", sampleRateHertz: 48000 };
  if (m.includes("wav") || m.includes("x-wav") || m.includes("l16")) return { encoding: "LINEAR16" };
  if (m.includes("flac")) return { encoding: "FLAC" };
  return null;
}

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // synchronous recognize limit
const MAX_TTS_CHARS = 4500; // under the 5000-byte request limit

/**
 * Transcribe a short recording (up to about a minute).
 * @returns {Promise<{text:string, confidence:number|null, provider:'google'}>}
 */
export async function transcribe({ audio, mimeType, languageCode = "en-US", sampleRateHertz, fetchImpl = fetch }) {
  if (speechProvider() !== "google") throw new SpeechNotConfiguredError();
  if (!audio?.length) throw new AppError(400, "bad_request", "No audio received.");
  if (audio.length > MAX_AUDIO_BYTES) throw new AppError(413, "too_large", "The recording is too long. Keep voice messages under a minute.");
  const enc = encodingFor(mimeType);
  if (!enc) throw new AppError(415, "unsupported_audio", `Audio format ${mimeType || "unknown"} is not supported for server transcription; the app will use the browser's speech recognition.`);
  const body = {
    config: {
      encoding: enc.encoding,
      ...(sampleRateHertz || enc.sampleRateHertz ? { sampleRateHertz: sampleRateHertz || enc.sampleRateHertz } : {}),
      languageCode,
      enableAutomaticPunctuation: true,
      model: "latest_short",
    },
    audio: { content: Buffer.from(audio).toString("base64") },
  };
  const data = await googleCall(fetchImpl, "https://speech.googleapis.com/v1/speech:recognize", body);
  const alts = (data.results ?? []).map((r) => r.alternatives?.[0]).filter(Boolean);
  const text = alts.map((a) => a.transcript.trim()).join(" ").trim();
  const confidence = alts.length ? alts.reduce((s, a) => s + (a.confidence ?? 0), 0) / alts.length : null;
  return { text, confidence, provider: "google" };
}

/**
 * Synthesize speech as MP3.
 * @returns {Promise<{audio:Buffer, mimeType:'audio/mpeg'}>}
 */
export async function synthesize({ text, languageCode = "en-US", voiceName, speakingRate = 1.0, fetchImpl = fetch }) {
  if (speechProvider() !== "google") throw new SpeechNotConfiguredError();
  const clean = String(text ?? "").trim().slice(0, MAX_TTS_CHARS);
  if (!clean) throw new AppError(400, "bad_request", "Nothing to say.");
  const body = {
    input: { text: clean },
    voice: { languageCode, ...(voiceName ? { name: voiceName } : { ssmlGender: "FEMALE" }) },
    audioConfig: { audioEncoding: "MP3", speakingRate },
  };
  const data = await googleCall(fetchImpl, "https://texttospeech.googleapis.com/v1/text:synthesize", body);
  if (!data.audioContent) throw new AppError(502, "speech_failed", "The speech service returned no audio. Please try again or read the answer on screen.");
  return { audio: Buffer.from(data.audioContent, "base64"), mimeType: "audio/mpeg" };
}

async function googleCall(fetchImpl, url, body) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": config.google.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new AppError(502, "speech_unavailable", "The speech service could not be reached. Please try again or use text.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message ? `: ${String(data.error.message).slice(0, 200)}` : "";
    throw new AppError(502, "speech_failed", `The speech service returned an error (${res.status})${msg}.`);
  }
  return data;
}
