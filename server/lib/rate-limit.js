// In-memory sliding-window rate limits (one server process; enough for the public demo).
// take(key) records one use and says whether it was allowed and, if not, how long to wait.

export function slidingWindow({ limit, windowMs, maxKeys = 10_000 }) {
  const hits = new Map();
  return {
    limit,
    windowMs,
    take(key, now = Date.now()) {
      const from = now - windowMs;
      const list = (hits.get(key) ?? []).filter((t) => t > from);
      if (list.length >= limit) {
        hits.set(key, list);
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000)) };
      }
      list.push(now);
      hits.set(key, list);
      // Forget the oldest keys so a flood of fake keys can't grow memory without bound.
      if (hits.size > maxKeys) hits.delete(hits.keys().next().value);
      return { ok: true, remaining: limit - list.length };
    },
    reset() {
      hits.clear();
    },
  };
}
