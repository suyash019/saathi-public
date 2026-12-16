// QA finding: the 2-minute demo video was a static CDN asset outside every request limit. It is now
// served by the API (server/routes/media.js) with range support and a strict per-connection limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import path from "node:path";
import { setup } from "../helpers.js";
import { ROOT } from "../../server/config.js";
import { byteWindow } from "../../server/lib/request-limits.js";

const URL = "/api/media/saathi-demo.mp4";
const SIZE = statSync(path.join(ROOT, "media", "saathi-demo.mp4")).size;

/** A fresh app with the media limits from env (limits are read when the route registers). */
async function withLimits(env, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) (saved[k] = process.env[k]), (process.env[k] = v);
  try {
    return await fn(await setup());
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

const noPath = (res) => {
  for (const text of [res.body ?? "", JSON.stringify(res.headers)]) {
    assert.ok(!text.includes(ROOT) && !text.includes(ROOT.replace(/\\/g, "/")), "no file system path in the response");
    assert.ok(!/[A-Za-z]:\\|\/app\/media|media[\\/]saathi/.test(text), "no file system path in the response");
  }
};

test("a signed-out visitor gets the whole video with its length, type and range support", async () => {
  const t = await setup();
  const res = await t.app.inject({ method: "GET", url: URL });
  assert.equal(res.statusCode, 200);
  assert.equal(Number(res.headers["content-length"]), SIZE);
  assert.equal(res.rawPayload.length, SIZE);
  assert.equal(res.headers["content-type"], "video/mp4");
  assert.equal(res.headers["accept-ranges"], "bytes");
  assert.equal(res.headers["cache-control"], "public, max-age=86400");
  // MP4 files start with an "ftyp" box.
  assert.equal(res.rawPayload.subarray(4, 8).toString("latin1"), "ftyp");
  noPath({ ...res, body: "" });

  const head = await t.app.inject({ method: "HEAD", url: URL });
  assert.equal(head.statusCode, 200);
  assert.equal(Number(head.headers["content-length"]), SIZE);
  assert.equal(head.rawPayload.length, 0);
});

test("only GET and HEAD are public; nothing in the URL picks another file", async () => {
  const t = await setup();
  const post = await t.app.inject({ method: "POST", url: URL, headers: { "x-requested-with": "caregiver-app" }, payload: {} });
  assert.equal(post.statusCode, 401);
  for (const url of ["/api/media/..%2F..%2Fpackage.json", "/api/media/..%2Fsaathi-demo.mp4", "/api/media/app.db", "/api/media/saathi-demo.vtt", "/api/media/saathi-demo.mp4/"]) {
    const res = await t.app.inject({ method: "GET", url });
    assert.ok([401, 404].includes(res.statusCode), `${url} -> ${res.statusCode}`);
    assert.ok(!res.body.includes('"dependencies"'), url);
    assert.notEqual(res.headers["content-type"], "video/mp4", url);
    noPath(res);
  }
});

test("a range request answers 206 with the exact bytes and Content-Range", async () => {
  const t = await setup();
  const full = (await t.app.inject({ method: "GET", url: URL })).rawPayload;
  const res = await t.app.inject({ method: "GET", url: URL, headers: { range: "bytes=100-1123" } });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["content-range"], `bytes 100-1123/${SIZE}`);
  assert.equal(Number(res.headers["content-length"]), 1024);
  assert.deepEqual(res.rawPayload, full.subarray(100, 1124));

  const open = await t.app.inject({ method: "GET", url: URL, headers: { range: `bytes=${SIZE - 10}-` } });
  assert.equal(open.statusCode, 206);
  assert.equal(open.headers["content-range"], `bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
  assert.equal(open.rawPayload.length, 10);

  const suffix = await t.app.inject({ method: "GET", url: URL, headers: { range: "bytes=-5" } });
  assert.equal(suffix.statusCode, 206);
  assert.equal(suffix.headers["content-range"], `bytes ${SIZE - 5}-${SIZE - 1}/${SIZE}`);
  assert.deepEqual(suffix.rawPayload, full.subarray(SIZE - 5));

  // An end past the file is clipped to the last byte.
  const past = await t.app.inject({ method: "GET", url: URL, headers: { range: `bytes=${SIZE - 3}-${SIZE + 500}` } });
  assert.equal(past.statusCode, 206);
  assert.equal(past.headers["content-range"], `bytes ${SIZE - 3}-${SIZE - 1}/${SIZE}`);
});

test("an out-of-range or malformed range answers 416 with the file size", async () => {
  const t = await setup();
  for (const range of [`bytes=${SIZE}-`, `bytes=${SIZE + 10}-${SIZE + 20}`, "bytes=500-100", "bytes=abc", "bytes=0-1,5-9", "items=0-10", "bytes=-0"]) {
    const res = await t.app.inject({ method: "GET", url: URL, headers: { range } });
    assert.equal(res.statusCode, 416, range);
    assert.equal(res.headers["content-range"], `bytes */${SIZE}`, range);
    noPath(res);
  }
});

test("past the per-connection request limit the video answers 429 with Retry-After", async () => {
  await withLimits({ SAATHI_RATE_MEDIA_PER_10_MIN: "3" }, async (t) => {
    const get = (ip) => t.app.inject({ method: "GET", url: URL, headers: { range: "bytes=0-99" }, remoteAddress: ip });
    for (let i = 0; i < 3; i++) assert.equal((await get("203.0.113.7")).statusCode, 206);
    const limited = await get("203.0.113.7");
    assert.equal(limited.statusCode, 429);
    assert.ok(Number(limited.headers["retry-after"]) > 0);
    assert.equal(limited.json().error.code, "slow_down");
    noPath(limited);
    // Another connection is unaffected.
    assert.equal((await get("198.51.100.4")).statusCode, 206);
  });
});

test("past the per-connection byte budget the video answers 429 until the window frees up", async () => {
  await withLimits({ SAATHI_RATE_MEDIA_BYTES_PER_HOUR: String(SIZE + 1) }, async (t) => {
    const get = (headers = {}) => t.app.inject({ method: "GET", url: URL, headers, remoteAddress: "203.0.113.9" });
    assert.equal((await get()).statusCode, 200); // one full download, SIZE bytes charged
    assert.equal((await get({ range: "bytes=0-0" })).statusCode, 206); // 1 byte left
    const limited = await get({ range: "bytes=0-99" });
    assert.equal(limited.statusCode, 429);
    assert.ok(Number(limited.headers["retry-after"]) > 0);
  });
});

test("the byte window frees bytes as they leave the window", () => {
  const w = byteWindow({ limit: 100, windowMs: 60 * 60_000 });
  const t0 = 1_000_000;
  w.charge("ip", 60, t0);
  assert.equal(w.check("ip", t0).ok, true);
  w.charge("ip", 50, t0 + 2 * 60_000);
  const r = w.check("ip", t0 + 3 * 60_000);
  assert.equal(r.ok, false);
  assert.equal(r.retryAfterSec, 57 * 60); // when the first 60 bytes leave the hour
  assert.equal(w.check("ip", t0 + 60 * 60_000 + 1).ok, true);
});
