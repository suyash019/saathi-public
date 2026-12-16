import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { config } from "../../server/config.js";
import { transcribe, synthesize, speechStatus, encodingFor } from "../../server/integrations/speech.js";

test("speech routes answer 501 with a clear message in browser mode", async () => {
  const { request } = await setup();
  const prev = { provider: config.speechProvider, key: config.google.apiKey };
  config.speechProvider = "browser";
  try {
    const cfg = (await request("GET", "/api/speech/config")).json();
    assert.equal(cfg.provider, "browser");
    assert.equal(cfg.server_transcription, false);
    const s = await request("POST", "/api/speech/synthesize", { text: "Hello" });
    assert.equal(s.statusCode, 501);
    assert.equal(s.json().error.code, "speech_not_configured");
    assert.match(s.json().error.message, /browser/);
    const tr = await request("POST", "/api/speech/transcribe", { audio: "x" });
    assert.equal(tr.statusCode, 501);
  } finally {
    config.speechProvider = prev.provider;
    config.google.apiKey = prev.key;
  }
});

test("Google speech calls use the API key header, never the URL, and map responses", async () => {
  const prev = { provider: config.speechProvider, key: config.google.apiKey };
  config.speechProvider = "google";
  config.google.apiKey = "test-key-not-real";
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes("speech:recognize")) return new Response(JSON.stringify({ results: [{ alternatives: [{ transcript: "what is on the schedule", confidence: 0.9 }] }] }), { status: 200 });
    return new Response(JSON.stringify({ audioContent: Buffer.from("mp3-bytes").toString("base64") }), { status: 200 });
  };
  try {
    assert.equal(speechStatus().provider, "google");
    const t = await transcribe({ audio: Buffer.from("fake-opus"), mimeType: "audio/webm;codecs=opus", fetchImpl });
    assert.equal(t.text, "what is on the schedule");
    const body = JSON.parse(seen[0].init.body);
    assert.equal(body.config.encoding, "WEBM_OPUS");
    assert.doesNotMatch(seen[0].url, /key=/);
    assert.equal(seen[0].init.headers["x-goog-api-key"], "test-key-not-real");
    const s = await synthesize({ text: "Breakfast is at nine.", fetchImpl });
    assert.equal(s.mimeType, "audio/mpeg");
    assert.equal(s.audio.toString(), "mp3-bytes");
    await assert.rejects(() => transcribe({ audio: Buffer.from("x"), mimeType: "audio/mp4", fetchImpl }), (e) => e.status === 415);
    const failing = async () => new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 });
    await assert.rejects(() => synthesize({ text: "hi", fetchImpl: failing }), (e) => e.status === 502 && /speech service/.test(e.message));
    assert.equal(encodingFor("audio/ogg;codecs=opus").encoding, "OGG_OPUS");
  } finally {
    config.speechProvider = prev.provider;
    config.google.apiKey = prev.key;
  }
});

test("Google text-to-speech has a daily character budget per account (billed per character)", async () => {
  const { request } = await setup();
  const prev = { provider: config.speechProvider, key: config.google.apiKey, fetch: globalThis.fetch, cap: process.env.SAATHI_TTS_CHARS_PER_DAY };
  config.speechProvider = "google";
  config.google.apiKey = "test-key-not-real";
  process.env.SAATHI_TTS_CHARS_PER_DAY = "12";
  globalThis.fetch = async () => new Response(JSON.stringify({ audioContent: Buffer.from("mp3").toString("base64") }), { status: 200 });
  try {
    assert.equal((await request("POST", "/api/speech/synthesize", { text: "Next: snack" })).statusCode, 200);
    const over = await request("POST", "/api/speech/synthesize", { text: "Then stretches" });
    assert.equal(over.statusCode, 429);
    assert.match(over.json().error.message, /paused for today/);
  } finally {
    config.speechProvider = prev.provider;
    config.google.apiKey = prev.key;
    globalThis.fetch = prev.fetch;
    if (prev.cap === undefined) delete process.env.SAATHI_TTS_CHARS_PER_DAY;
    else process.env.SAATHI_TTS_CHARS_PER_DAY = prev.cap;
  }
});
