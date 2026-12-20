/**
 * JSON Canonicalization Scheme (RFC 8785), for the values AI Catalog hashes and signs: Trust
 * Manifest payloads, entry extensions and inline artifacts.
 *
 * Strict about its input, because AI Catalog makes a value that is not valid JCS input fail the
 * binding instead of being coerced: non-finite numbers, lone surrogates, `undefined`, functions,
 * bigints and objects that are not plain JSON objects are refused with a `JcsError`.
 *
 * Output: object members sorted by their names' UTF-16 code units (what `Array.prototype.sort`
 * compares), numbers in ECMAScript's shortest round-trip form and strings in JSON.stringify's
 * escaping, which are the forms RFC 8785 prescribes.
 */

export class JcsError extends Error {}

// A high surrogate not followed by a low one, or a low surrogate not preceded by a high one.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function string(value: string, path: string): string {
  if (LONE_SURROGATE.test(value)) throw new JcsError(`${path}: a string with a lone surrogate is not JCS input`)
  return JSON.stringify(value)
}

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new JcsError(`${path}: ${value} is not a JSON number`)
      // JSON.stringify uses Number.prototype.toString, the serialization RFC 8785 §3.2.2.3 adopts;
      // it also writes -0 as 0.
      return JSON.stringify(value)
    case 'string':
      return string(value, path)
    case 'object': {
      if (Array.isArray(value)) {
        return `[${Array.from(value, (item, index) => serialize(item, `${path}[${index}]`)).join(',')}]`
      }
      const prototype = Object.getPrototypeOf(value)
      if (prototype !== Object.prototype && prototype !== null) {
        throw new JcsError(`${path}: only plain JSON objects can be canonicalized`)
      }
      const members = Object.keys(value)
        .sort()
        .map((key) => `${string(key, path)}:${serialize((value as Record<string, unknown>)[key], `${path}.${key}`)}`)
      return `{${members.join(',')}}`
    }
    default:
      throw new JcsError(`${path}: a ${typeof value} is not a JSON value`)
  }
}

/** The canonical form of a JSON value; hash or sign its UTF-8 bytes. */
export function canonicalize(value: unknown): string {
  return serialize(value, '$')
}
