// @ts-check
// Pure formatting helpers for the views. No DOM, no globals at module level: importable in Node.

/** Shown for missing or invalid figures. */
export const NO_VALUE = "—";

const LAMPORTS_PER_SOL = 1_000_000_000n;
const NEAR_LIMIT_RATIO = 0.9;

/** @type {Map<string, Intl.NumberFormat>} */
const numberFormats = new Map();

/** @param {string} locale */
function numberFormat(locale) {
  let fmt = numberFormats.get(locale);
  if (!fmt) {
    // "always" keeps 4-digit figures grouped in every locale (es would otherwise print 5443).
    const options = /** @type {any} */ ({ useGrouping: "always", maximumFractionDigits: 0 });
    fmt = new Intl.NumberFormat(locale, options);
    numberFormats.set(locale, fmt);
  }
  return fmt;
}

/**
 * Exact integer from a number, bigint or decimal string; null for anything else.
 * @param {unknown} v
 * @returns {bigint | null}
 */
function toBigInt(v) {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return Number.isSafeInteger(v) ? BigInt(v) : null;
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  return null;
}

/**
 * Non-negative exact integer, or null.
 * @param {unknown} v
 */
function toUnsigned(v) {
  const big = toBigInt(v);
  return big !== null && big >= 0n ? big : null;
}

/**
 * Integer with locale grouping (en 200,000; es 200.000). Accepts u64 strings without losing digits.
 * @param {number | bigint | string | null | undefined} n
 * @param {string} [locale]
 */
export function formatInt(n, locale = "en") {
  const big = toBigInt(n);
  const fmt = numberFormat(locale);
  if (big !== null) return fmt.format(big);
  if (typeof n === "number" && Number.isFinite(n)) return fmt.format(Math.trunc(n));
  return NO_VALUE;
}

/**
 * Lamports as a grouped integer; negative or invalid values show a dash.
 * @param {number | bigint | string | null | undefined} n
 * @param {string} [locale]
 */
export function formatLamports(n, locale = "en") {
  const big = toUnsigned(n);
  return big === null ? NO_VALUE : numberFormat(locale).format(big);
}

/**
 * Lamports as SOL with up to nine decimals and no trailing zeros ("1.5"), exact for u64 strings.
 * @param {number | bigint | string | null | undefined} lamports
 */
export function formatSol(lamports) {
  const big = toUnsigned(lamports);
  if (big === null) return NO_VALUE;
  const whole = big / LAMPORTS_PER_SOL;
  const frac = (big % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return frac === "" ? whole.toString() : `${whole}.${frac}`;
}

/**
 * "5,443 of 200,000" from a template with {consumed} and {limit} (pass the translated one).
 * Without a valid limit only the consumed figure is returned; without consumed, a dash.
 * @param {number | string | null | undefined} consumed
 * @param {number | string | null | undefined} limit
 * @param {string} [locale]
 * @param {string} [template]
 */
export function formatCu(consumed, limit, locale = "en", template = "{consumed} of {limit}") {
  const c = toUnsigned(consumed);
  if (c === null) return NO_VALUE;
  const fmt = numberFormat(locale);
  const l = toUnsigned(limit);
  if (l === null) return fmt.format(c);
  return template.replace("{consumed}", fmt.format(c)).replace("{limit}", fmt.format(l));
}

/**
 * First four characters, an ellipsis and the last four. Short values are returned as they are.
 * @param {string | null | undefined} addr
 */
export function shortAddress(addr) {
  if (typeof addr !== "string") return "";
  if (addr.length <= 9) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/**
 * Error code as hex ("0x7d6"); empty for anything that is not a non-negative integer.
 * @param {number | bigint | string | null | undefined} code
 */
export function toHex(code) {
  const big = toUnsigned(code);
  return big === null ? "" : `0x${big.toString(16)}`;
}

/**
 * Error code as an identifier: plain digits, never grouped ("2006", "6000"); dash when invalid.
 * @param {number | bigint | string | null | undefined} code
 */
export function formatCode(code) {
  const big = toUnsigned(code);
  return big === null ? NO_VALUE : big.toString();
}

/**
 * Share of the budget used, clamped to 0..1; null when it cannot be computed.
 * @param {number | null | undefined} consumed
 * @param {number | null | undefined} limit
 * @returns {number | null}
 */
export function meterRatio(consumed, limit) {
  if (typeof consumed !== "number" || typeof limit !== "number") return null;
  if (!Number.isFinite(consumed) || !Number.isFinite(limit) || limit <= 0 || consumed < 0) return null;
  return Math.min(1, consumed / limit);
}

/**
 * True when at least 90% of the limit was used.
 * @param {number | null | undefined} consumed
 * @param {number | null | undefined} limit
 */
export function isNearLimit(consumed, limit) {
  const ratio = meterRatio(consumed, limit);
  return ratio !== null && ratio >= NEAR_LIMIT_RATIO;
}

/** @type {[Intl.RelativeTimeFormatUnit, number][]} */
const RELATIVE_UNITS = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
];

/**
 * "2 minutes ago" style text for a Unix time in seconds.
 * @param {number | null | undefined} unixSeconds
 * @param {number} nowMs
 * @param {string} [locale]
 */
export function relativeTime(unixSeconds, nowMs, locale = "en") {
  if (typeof unixSeconds !== "number" || !Number.isFinite(unixSeconds) || !Number.isFinite(nowMs)) return NO_VALUE;
  const diff = unixSeconds - nowMs / 1000;
  const abs = Math.abs(diff);
  const [unit, size] = RELATIVE_UNITS.find(([, s]) => abs >= s) ?? RELATIVE_UNITS[RELATIVE_UNITS.length - 1] ?? ["second", 1];
  const value = Math.trunc(diff / size);
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(value === 0 ? 0 : value, unit);
}

/**
 * Date and time of a Unix time in seconds, in the given locale.
 * @param {number | null | undefined} unixSeconds
 * @param {string} [locale]
 */
export function formatDateTime(unixSeconds, locale = "en") {
  if (typeof unixSeconds !== "number" || !Number.isFinite(unixSeconds)) return NO_VALUE;
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return NO_VALUE;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

/**
 * @typedef {{ path: string, value: string | number | boolean | null, truncated?: boolean }} FlatRow
 */

/**
 * Flattens a decoded value into display rows with dotted and indexed paths ("a.b[0]").
 * Containers deeper than maxDepth become one row marked truncated; "... more element(s)" strings
 * produced by the decoder stay as ordinary rows.
 * @param {unknown} value
 * @param {number} [maxDepth]
 * @param {number} [maxRows]
 * @returns {FlatRow[]}
 */
export function flattenDecoded(value, maxDepth = 6, maxRows = 500) {
  /** @type {FlatRow[]} */
  const rows = [];
  let capped = false;

  /**
   * @param {unknown} v
   * @param {string} path
   * @param {number} depth
   */
  function walk(v, path, depth) {
    if (capped) return;
    if (rows.length >= maxRows) {
      capped = true;
      rows.push({ path: path === "" ? NO_VALUE : path, value: "…", truncated: true });
      return;
    }
    const isArray = Array.isArray(v);
    const isObject = typeof v === "object" && v !== null && !isArray;
    if (!isArray && !isObject) {
      rows.push({ path, value: scalar(v) });
      return;
    }
    const entries = isArray ? /** @type {unknown[]} */ (v).map((x, i) => [`${path}[${i}]`, x]) : Object.entries(/** @type {object} */ (v)).map(([k, x]) => [path === "" ? k : `${path}.${k}`, x]);
    if (entries.length === 0) {
      rows.push({ path, value: isArray ? "[]" : "{}" });
      return;
    }
    if (depth >= maxDepth) {
      rows.push({ path, value: isArray ? "[…]" : "{…}", truncated: true });
      return;
    }
    for (const [childPath, child] of entries) walk(child, String(childPath), depth + 1);
  }

  walk(value, "", 0);
  return rows;
}

/**
 * Reads the "missing inputs" list that pda_from_idl puts in its error text.
 * Returns null when the text is not a missing-inputs error.
 * @param {string} text
 * @returns {{ args: { key: string, type: string }[], accounts: { key: string, type: string }[] } | null}
 */
export function parseMissingInputs(text) {
  if (typeof text !== "string" || !text.includes("missing inputs:")) return null;
  /** @type {{ args: { key: string, type: string }[], accounts: { key: string, type: string }[] }} */
  const out = { args: [], accounts: [] };
  for (const line of text.split("\n")) {
    const m = /^- (arg|account field|account) "([^"]+)"(?: \(([^)]*)\))?/.exec(line.trim());
    if (!m) continue;
    const entry = { key: m[2] ?? "", type: m[3] ?? "" };
    if (m[1] === "arg") out.args.push(entry);
    else out.accounts.push(entry);
  }
  return out.args.length + out.accounts.length > 0 ? out : null;
}

/**
 * @param {unknown} v
 * @returns {string | number | boolean | null}
 */
function scalar(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  return String(v);
}
