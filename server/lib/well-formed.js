// Replace lone UTF-16 surrogates (e.g. "\uD800") with U+FFFD in request data before anything stores
// it or sends it to a model. Ill-formed text can make an external API reject the whole request, which
// used to push a caregiver log past its clinical review. Only plain JSON values are walked (objects,
// arrays, strings); Buffers, streams and class instances are left untouched.

const MAX_DEPTH = 32;

const isPlainObject = (v) => {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * Return a copy of a JSON-like value with every string (and object key) made well-formed.
 * Values that need no change are returned as they are. Nesting deeper than MAX_DEPTH is left as is.
 * @template T
 * @param {T} value
 * @param {number} [depth]
 * @returns {T}
 */
export function toWellFormedDeep(value, depth = 0) {
  if (typeof value === "string") return value.isWellFormed() ? value : value.toWellFormed();
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => toWellFormedDeep(v, depth + 1));
  if (isPlainObject(value)) {
    const out = Object.create(Object.getPrototypeOf(value));
    // defineProperty, not assignment, so a "__proto__" key stays a plain key.
    for (const [k, v] of Object.entries(value)) Object.defineProperty(out, k.toWellFormed(), { value: toWellFormedDeep(v, depth + 1), enumerable: true, writable: true, configurable: true });
    return out;
  }
  return value;
}
