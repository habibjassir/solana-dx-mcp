// @ts-check
// App shell: router, theme, locale, search, validator status.

import { initAuth, getStatus, callTool, ApiError } from "./api.js";
import { detectLocale, loadLocale, setStoredLocale, currentLocale, t } from "./i18n.js";
import { h, mount, clear, icon } from "./dom.js";
import * as explorer from "./views/explorer.js";
import { renderTx } from "./views/tx.js";
import { renderAccount } from "./views/account.js";

const THEME_KEY = "solana-dx-theme";
const STATUS_INTERVAL_MS = 10_000;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

/** @type {import("./api.js").StatusResponse | null} */
let status = null;
/** @type {"checking" | "ok" | "down"} */
let statusState = "checking";
let renderToken = 0;
/** Workspace tree visibility on narrow screens (ignored on desktop). */
let navOpen = false;
/** @type {ReturnType<typeof setInterval> | null} */
let statusTimer = null;

/** @param {string} hash */
export function navigate(hash) {
  const next = hash.startsWith("#") ? hash : `#${hash}`;
  if (globalThis.location.hash === next) void render();
  else globalThis.location.hash = next;
}

/** @returns {{ callTool: typeof callTool, t: typeof t, navigate: typeof navigate, status: typeof status }} */
function makeCtx() {
  return { callTool, t, navigate, status };
}

/**
 * @param {string} hash
 * @returns {{ name: string, params: Record<string, string> }}
 */
export function parseRoute(hash) {
  const path = hash.replace(/^#/, "");
  const parts = path.split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  const [a, b, c, d] = parts;
  if (a === "program" && b) {
    if (!c) return { name: "program", params: { name: b } };
    if (c === "ix" && d) return { name: "instruction", params: { name: b, ix: d } };
    if (c === "account" && d) return { name: "accountType", params: { name: b, type: d } };
    if (c === "errors") return { name: "errors", params: { name: b } };
    if (c === "recent") return { name: "recent", params: { name: b } };
    if (c === "failures") return { name: "failures", params: { name: b } };
  }
  if (a === "tx" && b) return { name: "tx", params: { signature: b } };
  if (a === "account" && b) return { name: "account", params: { address: b } };
  return { name: "home", params: {} };
}

/**
 * @param {string} input
 * @returns {string | null} hash to navigate to
 */
export function searchTarget(input) {
  const q = input.trim();
  if (!q) return null;
  if (BASE58.test(q) && q.length >= 64 && q.length <= 88) return `#/tx/${encodeURIComponent(q)}`;
  if (BASE58.test(q) && q.length >= 32 && q.length <= 44) return `#/account/${encodeURIComponent(q)}`;
  return `#/program/${encodeURIComponent(q)}`;
}

/** @returns {"dark" | "light"} */
function effectiveTheme() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  return globalThis.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyStoredTheme() {
  const stored = globalThis.localStorage?.getItem(THEME_KEY);
  if (stored === "dark" || stored === "light") document.documentElement.setAttribute("data-theme", stored);
}

function toggleTheme() {
  const next = effectiveTheme() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  globalThis.localStorage?.setItem(THEME_KEY, next);
  renderTopbar("theme-toggle");
}

async function toggleLocale() {
  const next = currentLocale() === "en" ? "es" : "en";
  setStoredLocale(next);
  await loadLocale(next);
  renderChrome("locale-toggle");
  void renderSidebarSafe();
  await render(false);
}

/** @param {HTMLElement} el */
function paintStatus(el) {
  let label;
  let dot = "";
  if (statusState === "ok" && status) {
    const version = status.rpc.solanaCore;
    label = version ? t("status.ok", { version }) : t("status.okNoVersion");
    dot = " status-dot--ok";
  } else if (statusState === "down") {
    label = t("status.down");
    dot = " status-dot--down";
  } else {
    label = t("status.checking");
  }
  mount(el, h("span", { class: `status-dot${dot}`, "aria-hidden": "true" }), h("span", null, label));
}

/** @param {boolean} open */
function setNavOpen(open) {
  navOpen = open;
  document.getElementById("sidebar")?.classList.toggle("sidebar--open", open);
  const btn = document.getElementById("nav-toggle");
  if (!btn) return;
  btn.setAttribute("aria-expanded", String(open));
  const svg = btn.querySelector("svg");
  if (svg) svg.replaceWith(icon(open ? "chevron-down" : "chevron-right"));
}

/** @param {string} [focusId] id of the control to refocus after rebuilding the bar */
function renderTopbar(focusId) {
  const bar = document.getElementById("topbar");
  if (!bar) return;
  const previous = /** @type {HTMLInputElement | null} */ (document.getElementById("search-input"));
  const query = previous ? previous.value : "";
  const nextLang = t("app.locale.next");
  const nextTheme = t(effectiveTheme() === "dark" ? "app.theme.light" : "app.theme.dark");

  const input = h("input", {
    id: "search-input", class: "field__input", type: "search", name: "q",
    autocomplete: "off", spellcheck: "false", placeholder: t("app.search.placeholder"),
  });
  /** @type {HTMLInputElement} */ (input).value = query;

  const form = h("form", {
    class: "topbar__search", role: "search",
    onSubmit: (/** @type {Event} */ e) => {
      e.preventDefault();
      const target = searchTarget(/** @type {HTMLInputElement} */ (input).value);
      if (target) navigate(target);
    },
  },
    h("label", { class: "sr-only", for: "search-input" }, t("app.search.label")),
    input,
    h("button", { class: "btn btn--icon", type: "submit", "aria-label": t("app.search.submit") }, icon("search")),
  );

  const statusEl = h("div", { class: "topbar__status", id: "status", role: "status" });
  paintStatus(statusEl);

  mount(bar,
    h("a", { class: "topbar__brand", href: "#/", "aria-label": t("app.home") }, t("app.title")),
    h("button", {
      id: "nav-toggle", class: "btn topbar__nav", type: "button",
      "aria-expanded": String(navOpen), "aria-controls": "sidebar",
      onClick: () => { setNavOpen(!navOpen); },
    }, icon(navOpen ? "chevron-down" : "chevron-right"), h("span", null, t("app.nav"))),
    statusEl,
    h("div", { class: "topbar__spacer" }),
    form,
    h("div", { class: "topbar__actions" },
      h("button", {
        id: "locale-toggle", class: "btn btn--ghost", type: "button",
        "aria-label": t("app.locale.toggle", { language: nextLang }),
        onClick: () => { void toggleLocale(); },
      }, icon("languages"), h("span", null, nextLang)),
      h("button", {
        id: "theme-toggle", class: "btn btn--ghost btn--icon", type: "button",
        "aria-label": t("app.theme.toggle", { theme: nextTheme }),
        onClick: toggleTheme,
      }, icon(effectiveTheme() === "dark" ? "sun" : "moon")),
    ),
  );
  if (focusId) document.getElementById(focusId)?.focus();
}

async function renderSidebarSafe() {
  const side = document.getElementById("sidebar");
  if (!side) return;
  side.setAttribute("aria-label", t("app.nav"));
  try {
    await explorer.renderSidebar(side, makeCtx());
  } catch (err) {
    mount(side, errorNotice(err));
  }
}

/** @param {string} [focusId] */
function renderChrome(focusId) {
  const skip = document.getElementById("skip-link");
  if (skip) skip.textContent = t("app.skip");
  document.title = t("app.title");
  renderTopbar(focusId);
}

/** @param {unknown} err */
function errorText(err) {
  if (err instanceof ApiError) {
    if (err.code === "unauthorized" || err.code === "network" || err.code === "parse") return t(`app.error.${err.code}`);
    return err.message;
  }
  return t("app.error.generic");
}

/** @param {unknown} err */
function errorNotice(err) {
  const message = errorText(err);
  return h("div", { class: "notice", role: "alert" }, icon("alert"),
    h("div", null, h("h2", { class: "panel__title", tabindex: "-1" }, t("app.error.title")), h("p", { class: "muted" }, message)));
}

/** @param {boolean} [moveFocus] move focus to the page heading (route changes only) */
async function render(moveFocus = true) {
  const main = document.getElementById("main");
  if (!main) return;
  const token = ++renderToken;
  if (moveFocus && navOpen) setNavOpen(false);
  const route = parseRoute(globalThis.location.hash);
  const scratch = h("div", { class: "main__content" });
  mount(main, h("p", { class: "muted", role: "status" }, t("app.loading")));
  const ctx = makeCtx();
  try {
    switch (route.name) {
      case "program": await explorer.renderProgram(scratch, { name: route.params.name }, ctx); break;
      case "instruction": await explorer.renderInstruction(scratch, { name: route.params.name, ix: route.params.ix }, ctx); break;
      case "accountType": await explorer.renderAccountType(scratch, { name: route.params.name, type: route.params.type }, ctx); break;
      case "errors": await explorer.renderErrors(scratch, { name: route.params.name }, ctx); break;
      case "recent": await explorer.renderRecent(scratch, { name: route.params.name }, ctx); break;
      case "failures": await explorer.renderFailures(scratch, { name: route.params.name }, ctx); break;
      case "tx": await renderTx(scratch, { signature: route.params.signature }, ctx); break;
      case "account": await renderAccount(scratch, { address: route.params.address }, ctx); break;
      default: await explorer.renderHome(scratch, {}, ctx);
    }
  } catch (err) {
    if (token !== renderToken) return;
    clear(scratch);
    scratch.appendChild(errorNotice(err));
  }
  if (token !== renderToken) return;
  mount(main, ...Array.from(scratch.childNodes));
  if (!moveFocus) return;
  const heading = /** @type {HTMLElement | null} */ (main.querySelector("h1, h2"));
  const focusTarget = heading ?? main;
  if (!focusTarget.hasAttribute("tabindex")) focusTarget.setAttribute("tabindex", "-1");
  focusTarget.focus({ preventScroll: false });
}

async function refreshStatus() {
  try {
    status = await getStatus();
    statusState = status.rpc.healthy ? "ok" : "down";
  } catch {
    status = null;
    statusState = "down";
  }
  const el = document.getElementById("status");
  if (el) paintStatus(el);
}

async function start() {
  applyStoredTheme();
  const hasToken = initAuth();
  try {
    await loadLocale(detectLocale());
  } catch {
    // Keep going with raw keys; the server may be unreachable.
  }
  renderChrome();
  const main = document.getElementById("main");
  if (!hasToken) {
    if (main) {
      mount(main, h("div", { class: "notice", role: "alert" }, icon("alert"),
        h("div", null, h("h1", { class: "panel__title", tabindex: "-1" }, t("app.noToken.title")), h("p", { class: "muted" }, t("app.noToken.body")))));
    }
    return;
  }
  globalThis.addEventListener("hashchange", () => { void render(); });
  void renderSidebarSafe();
  await refreshStatus();
  if (statusTimer) clearInterval(statusTimer);
  statusTimer = setInterval(() => { void refreshStatus(); }, STATUS_INTERVAL_MS);
  await render();
}

if (typeof globalThis.document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { void start(); });
  else void start();
}
