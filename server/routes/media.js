// The cover page's 2-minute demo video, served by the API instead of the static CDN so every byte goes
// through a per-connection limit: requests per 10 minutes and bytes per hour (server/lib/request-limits.js),
// on top of the general /api limits. One fixed file; nothing in the request picks the path.
// Public (GET/HEAD only, see app.js): the cover page that shows it is seen before signing in.
// Range requests are supported (206 / 416) so players can seek without downloading the whole file.
import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { mediaLimits } from "../lib/request-limits.js";
import { AppError } from "../lib/util.js";

export const DEMO_VIDEO_URL = "/api/media/saathi-demo.mp4";
const FILE = path.join(ROOT, "media", "saathi-demo.mp4");
const FULL_DOWNLOADS_PER_HOUR = 4;
const RANGE = /^bytes=(\d*)-(\d*)$/;

function fileSize() {
  try {
    const s = statSync(FILE);
    return s.isFile() ? s.size : null;
  } catch {
    return null;
  }
}

/** { start, end } (inclusive) for a single "bytes=" range, or null when it can't be served. */
export function parseRange(header, size) {
  const m = RANGE.exec(String(header).trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end;
  if (m[1] === "") {
    // Suffix range: the last N bytes.
    const n = Number(m[2]);
    if (!(n > 0)) return null;
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return null;
  return { start, end };
}

export default async function mediaRoutes(app) {
  const limits = mediaLimits({ bytesPerHour: FULL_DOWNLOADS_PER_HOUR * (fileSize() ?? 30 * 1024 * 1024) });

  const refuse = (reply, r) => {
    reply.header("retry-after", String(r.retryAfterSec));
    throw new AppError(429, "slow_down", "The demo video was requested too often from this connection. Please try again later.");
  };

  const common = (reply, size) => {
    reply.header("accept-ranges", "bytes");
    reply.header("content-type", "video/mp4");
    // Browsers may keep it for a day; shared caches (the CDN in front of the API) must not, so every
    // byte stays under this route's limit.
    reply.header("cache-control", "public, max-age=86400");
    reply.header("cdn-cache-control", "no-store");
    reply.header("content-disposition", 'inline; filename="Saathi-Demo.mp4"');
    if (size !== undefined) reply.header("content-length", String(size));
  };

  const notFound = () => new AppError(404, "not_found", "Not found");

  app.route({
    method: "HEAD",
    url: DEMO_VIDEO_URL,
    handler: async (req, reply) => {
      const r = limits.requests.take(req.ip);
      if (!r.ok) refuse(reply, r);
      const size = fileSize();
      if (size === null) throw notFound();
      common(reply, size);
      return reply.status(200).send();
    },
  });

  app.route({
    method: "GET",
    url: DEMO_VIDEO_URL,
    exposeHeadRoute: false,
    handler: async (req, reply) => {
      let r = limits.requests.take(req.ip);
      if (!r.ok) refuse(reply, r);
      if (!(r = limits.bytes.check(req.ip)).ok) refuse(reply, r);
      const size = fileSize();
      if (size === null) throw notFound();

      let start = 0;
      let end = size - 1;
      let status = 200;
      const header = req.headers.range;
      if (header !== undefined) {
        const range = parseRange(header, size);
        if (!range) {
          reply.header("accept-ranges", "bytes");
          reply.header("content-range", `bytes */${size}`);
          throw new AppError(416, "range_not_satisfiable", "That part of the video doesn't exist.");
        }
        ({ start, end } = range);
        status = 206;
        reply.header("content-range", `bytes ${start}-${end}/${size}`);
      }

      common(reply, end - start + 1);
      const ip = req.ip;
      const stream = createReadStream(FILE, { start, end });
      // Count what actually goes out: players often stop reading an open-ended range early.
      stream.on("data", (chunk) => limits.bytes.charge(ip, chunk.length));
      // A read error goes to the app's error handler (a generic 500 before any byte is sent, otherwise
      // the connection is closed), so the file system path never reaches the client.
      return reply.status(status).send(stream);
    },
  });
}
