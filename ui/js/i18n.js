// @ts-check
// Flat dotted-key translations loaded from /i18n/app.<lang>.json and /i18n/views.<lang>.json.

export const SUPPORTED_LOCALES = ["en", "es"];

const LOCALE_KEY = "solana-dx-locale";

/** @type {Record<string, string>} */
let messages = {};
let locale = "en";

/** @param {string | null | undefined} lang */
function normalize(lang) {
  const base = String(lang ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
  return SUPPORTED_LOCALES.includes(base) ? base : "en";
}

/** @param {string} lang */
export async function loadLocale(lang) {
  const next = normalize(lang);
  const merged = {};
  for (const file of ["app", "views"]) {
    const res = await fetch(`/i18n/${file}.${next}.json`);
    if (!res.ok) throw new Error(`Could not load ${file}.${next}.json`);
    Object.assign(merged, await res.json());
  }
  messages = merged;
  locale = next;
  document.documentElement.lang = next;
}

/**
 * @param {string} key
 * @param {Record<string, string | number>} [params]
 */
export function t(key, params) {
  const value = messages[key];
  if (value === undefined) return key;
  if (!params) return value;
  return value.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
}

export function currentLocale() {
  return locale;
}

export function detectLocale() {
  const stored = globalThis.localStorage?.getItem(LOCALE_KEY);
  if (stored && SUPPORTED_LOCALES.includes(stored)) return stored;
  return normalize(globalThis.navigator?.language);
}

/** @param {string} lang */
export function setStoredLocale(lang) {
  globalThis.localStorage.setItem(LOCALE_KEY, normalize(lang));
}
