// @ts-check
// Transaction debugger: status, error card, one row per instruction with its compute-unit meter, events, logs.

import { h, icon, mount } from "../dom.js";
import { currentLocale } from "../i18n.js";
import { formatCode, formatCu, formatInt, formatLamports, formatSol, isNearLimit, meterRatio, relativeTime, shortAddress, toHex } from "../format.js";
import { addressEl, badge, callData, claim, copyButton, errorMessage, kvList, loadingEl, noticeEl, panel, routes, shortAddressEl, stat, table, valueTree } from "./explorer.js";

/** @typedef {import("./explorer.js").ViewContext} ViewContext */

const LOG_COLLAPSE_AFTER = 30;

/**
 * @param {number} blockTime unix seconds
 * @param {string} locale
 */
function timeOnly(blockTime, locale) {
  return new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(new Date(blockTime * 1000));
}

/**
 * @param {number} blockTime unix seconds
 * @param {string} locale
 */
function dateOnly(blockTime, locale) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(blockTime * 1000));
}

/**
 * @param {ViewContext} ctx
 * @param {string} source
 */
function sourceLabel(ctx, source) {
  switch (source) {
    case "idl":
      return ctx.t("tx.source.idl");
    case "anchor":
      return ctx.t("tx.source.anchor");
    case "system":
      return ctx.t("tx.source.system");
    case "spl-token":
      return ctx.t("tx.source.splToken");
    case "spl-token-2022":
      return ctx.t("tx.source.splToken2022");
    case "associated-token":
      return ctx.t("tx.source.associatedToken");
    case "compute-budget":
      return ctx.t("tx.source.computeBudget");
    case "log":
      return ctx.t("tx.source.log");
    case "runtime":
      return ctx.t("tx.source.runtime");
    default:
      return source;
  }
}

/**
 * @param {ViewContext} ctx
 * @param {string} result
 */
function resultBadge(ctx, result) {
  switch (result) {
    case "success":
      return badge("success", ctx.t("tx.result.success"), "check");
    case "failed":
      return badge("danger", ctx.t("tx.result.failed"), "x");
    case "not run":
      return badge("neutral", ctx.t("tx.result.notRun"), "circle");
    default:
      return badge("neutral", ctx.t("tx.result.unknown"), "circle");
  }
}

/**
 * Program as a name when known, otherwise a shortened address; the full address is the tooltip.
 * @param {string | undefined} programName
 * @param {string} program
 */
function programLabel(programName, program) {
  return h("span", { class: programName ? "" : "mono", title: program }, programName ?? shortAddress(program));
}

/**
 * @param {ViewContext} ctx
 * @param {any} error
 */
function errorCard(ctx, error) {
  /** @type {[string, any][]} */
  const rows = [];
  if (typeof error.instructionIndex === "number") rows.push([ctx.t("tx.error.instruction"), h("span", { class: "ix-index mono" }, `#${error.instructionIndex}`)]);
  if (error.program) rows.push([ctx.t("tx.error.program"), [programLabel(error.programName, error.program), " ", addressEl(ctx, error.program)]]);
  if (typeof error.customCode === "number") rows.push([ctx.t("tx.error.code"), h("span", { class: "mono" }, `${formatCode(error.customCode)} (${toHex(error.customCode)})`)]);
  if (error.name) rows.push([ctx.t("tx.error.name"), h("span", { class: "mono" }, error.name)]);
  if (error.message) rows.push([ctx.t("tx.error.message"), error.message]);
  if (error.source) rows.push([ctx.t("tx.error.source"), sourceLabel(ctx, error.source)]);
  const anchor = error.anchor;
  if (anchor) {
    if (anchor.account) rows.push([ctx.t("tx.error.anchorAccount"), h("span", { class: "mono" }, anchor.account)]);
    if (anchor.location) rows.push([ctx.t("tx.error.location"), h("span", { class: "mono" }, anchor.location)]);
    if (anchor.left !== undefined) rows.push([ctx.t("tx.error.left"), h("span", { class: "mono" }, anchor.left)]);
    if (anchor.right !== undefined) rows.push([ctx.t("tx.error.right"), h("span", { class: "mono" }, anchor.right)]);
  }
  const title = typeof error.instructionIndex === "number" ? ctx.t("tx.error.titleAt", { index: error.instructionIndex }) : ctx.t("tx.error.title");
  return h("section", { class: "error-card", role: "alert" }, h("h2", null, icon("alert"), " ", title), h("p", null, error.text), rows.length > 0 ? kvList(rows) : null);
}

/**
 * Full-width compute-unit meter followed by its figures; null-safe when the logs carried no compute data.
 * @param {ViewContext} ctx
 * @param {{ consumed: number | null, limit: number | null } | undefined} cu
 * @returns {any[]}
 */
function cuBlock(ctx, cu) {
  const locale = currentLocale();
  if (!cu || cu.consumed === null) return [h("p", { class: "muted" }, ctx.t("tx.cu.none"))];
  const figures = cu.limit === null ? ctx.t("tx.cu.consumedOnly", { consumed: formatInt(cu.consumed, locale) }) : formatCu(cu.consumed, cu.limit, locale, ctx.t("tx.cu.figures"));
  const ratio = meterRatio(cu.consumed, cu.limit);
  if (ratio === null) return [h("p", null, h("span", { class: "mono" }, figures))];
  const near = isNearLimit(cu.consumed, cu.limit);
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(ratio);
  const fill = h("div", { class: "meter__fill" });
  // CSSOM, not a style attribute: the page policy forbids inline styles.
  fill.style.setProperty("width", `${(ratio * 100).toFixed(2)}%`);
  return [
    h("div", { class: near ? "meter meter--near-limit" : "meter", role: "img", "aria-label": ctx.t("tx.cu.meterLabel", { figures, percent }) }, fill, h("div", { class: "meter__tick" })),
    h(
      "p",
      { class: "ix-figures" },
      h("span", { class: "mono" }, figures),
      " ",
      h("span", { class: "muted mono" }, `· ${percent}`),
      near ? [" ", icon("alert"), " ", h("span", null, ctx.t("tx.cu.nearLimit"))] : null,
    ),
  ];
}

/**
 * @param {ViewContext} ctx
 * @param {any} ix
 * @param {any} cu
 */
function instructionRow(ctx, ix, cu) {
  const failed = ix.result === "failed";
  /** @type {any[]} */
  const details = [];
  if (ix.args && Object.keys(ix.args).length > 0) details.push(h("h3", null, ctx.t("tx.ix.args")), valueTree(ctx, ix.args, { link: true }));
  if (ix.accounts.length > 0) {
    details.push(
      h("h3", null, ctx.t("tx.ix.accounts")),
      table(
        [ctx.t("tx.table.position"), ctx.t("tx.table.name"), ctx.t("tx.table.address"), ctx.t("tx.table.flags")],
        ix.accounts.map((/** @type {any} */ a, /** @type {number} */ i) => [
          h("span", { class: "mono" }, String(i)),
          a.name ? h("span", { class: "mono" }, a.name) : h("span", { class: "muted" }, ctx.t("tx.ix.unnamed")),
          shortAddressEl(ctx, a.address, { link: true }),
          [a.writable ? badge("neutral", ctx.t("common.writable")) : badge("neutral", ctx.t("common.readonly")), a.signer ? [" ", badge("neutral", ctx.t("common.signer"))] : null],
        ]),
        { columns: ["cell--num", "", "cell--addr", ""] },
      ),
    );
  }
  if (ix.inner.length > 0) {
    details.push(
      h("h3", null, ctx.t("tx.ix.inner", { count: formatInt(ix.inner.length, currentLocale()) })),
      h(
        "ol",
        null,
        ix.inner.map((/** @type {any} */ inner) =>
          h(
            "li",
            inner.instruction === "emit_cpi event" ? { class: "muted" } : null,
            programLabel(inner.programName, inner.program),
            " ",
            h("span", { class: "mono" }, inner.instruction === "emit_cpi event" ? ctx.t("tx.ix.emitCpi") : (inner.instruction ?? ctx.t("tx.ix.unknown"))),
            " ",
            h("span", { class: "muted" }, ctx.t("tx.ix.depth", { depth: inner.depth })),
          ),
        ),
      ),
    );
  }
  return h(
    "article",
    { class: failed ? "row row--failed" : "row" },
    h(
      "div",
      { class: "row__head" },
      h("span", { class: "ix-index mono" }, `#${ix.index}`),
      programLabel(ix.programName, ix.program),
      h("span", { class: "mono" }, ix.instruction ?? ctx.t("tx.ix.unknown")),
      resultBadge(ctx, ix.result),
    ),
    ...cuBlock(ctx, cu),
    details.length > 0 ? h("details", { open: failed }, h("summary", null, ctx.t("tx.ix.details")), details) : null,
  );
}

/**
 * Log block, collapsed after 30 lines with a toggle.
 * @param {ViewContext} ctx
 * @param {string[]} logs
 */
function logBlock(ctx, logs) {
  if (logs.length === 0) return h("div", { class: "empty" }, ctx.t("tx.logs.empty"));
  const pre = h("pre", { class: "logs" });
  const long = logs.length > LOG_COLLAPSE_AFTER;
  let open = !long;
  const toggle = h("button", { type: "button", class: "btn", "aria-expanded": String(open) });
  const sync = () => {
    pre.textContent = (open ? logs : logs.slice(0, LOG_COLLAPSE_AFTER)).join("\n");
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? ctx.t("tx.logs.showFewer", { count: LOG_COLLAPSE_AFTER }) : ctx.t("tx.logs.showAll", { count: formatInt(logs.length, currentLocale()) });
  };
  toggle.addEventListener("click", () => {
    open = !open;
    sync();
  });
  sync();
  return h("div", null, pre, long ? toggle : null, " ", copyButton(ctx, logs.join("\n")));
}

/**
 * @param {HTMLElement} container
 * @param {{ signature: string }} params
 * @param {ViewContext} ctx
 */
export async function renderTx(container, { signature }, ctx) {
  const alive = claim(container);
  mount(container, loadingEl(ctx));
  try {
    /** @type {any} */
    const x = await callData(ctx, "tx_explain", { signature });
    if (!alive()) return;
    const locale = currentLocale();
    const failed = x.status === "failed";
    /** @type {any[]} */
    const perCu = x.computeUnits?.perInstruction ?? [];
    /** @type {any[]} */
    const instructions = x.instructions ?? [];
    /** @type {any[]} */
    const events = x.events ?? [];
    /** @type {string[]} */
    const warnings = x.warnings ?? [];
    const names = new Map(instructions.filter((ix) => ix.programName).map((ix) => [ix.program, ix.programName]));
    const sig = x.signature || signature;
    const now = Date.now();

    const hasTime = x.blockTime !== null && x.blockTime !== undefined;
    const time = hasTime ? timeOnly(x.blockTime, locale) : h("span", { class: "muted" }, ctx.t("common.unknown"));
    const timeSub = hasTime ? `${dateOnly(x.blockTime, locale)} · ${relativeTime(x.blockTime, now, locale)}` : null;

    mount(
      container,
      h("h1", null, ctx.t("tx.title")),
      h("p", null, h("span", { class: "mono" }, sig), copyButton(ctx, sig)),
      h(
        "div",
        { class: "stats" },
        stat(ctx.t("tx.status.label"), failed ? badge("danger", ctx.t("tx.status.failed"), "x") : badge("success", ctx.t("tx.status.success"), "check")),
        stat(ctx.t("tx.status.slot"), formatInt(x.slot, locale)),
        stat(ctx.t("tx.status.time"), time, false, timeSub),
        stat(ctx.t("tx.status.fee"), ctx.t("common.lamportsUnit", { count: formatLamports(x.fee, locale) }), false, ctx.t("common.solUnit", { amount: formatSol(x.fee) })),
        stat(ctx.t("tx.status.version"), x.version === 0 ? ctx.t("tx.version.v0") : ctx.t("tx.version.legacy")),
        x.computeUnits?.consumed !== null && x.computeUnits?.consumed !== undefined ? stat(ctx.t("tx.status.computeUnits"), formatInt(x.computeUnits.consumed, locale)) : null,
      ),
      x.error ? errorCard(ctx, x.error) : null,
      warnings.map((w) => h("div", { class: "notice" }, icon("alert"), " ", h("span", null, w))),
      panel(
        ctx.t("tx.instructions.title", { count: formatInt(instructions.length, locale) }),
        instructions.length === 0 ? h("div", { class: "empty" }, ctx.t("tx.instructions.empty")) : instructions.map((ix) => instructionRow(ctx, ix, perCu.find((p) => p.index === ix.index))),
      ),
      panel(
        ctx.t("tx.events.title", { count: formatInt(events.length, locale) }),
        events.length === 0
          ? h("div", { class: "empty" }, ctx.t("tx.events.empty"))
          : events.map((e) => h("div", { class: "card" }, h("h3", null, programLabel(names.get(e.program), e.program), " ", h("span", { class: "mono" }, e.event), " ", badge("neutral", e.source === "cpi" ? ctx.t("tx.events.viaCpi") : ctx.t("tx.events.fromLogs"))), valueTree(ctx, e.value, { link: true }))),
      ),
      panel(ctx.t("tx.logs.title"), logBlock(ctx, x.logs ?? [])),
      h("p", { class: "muted" }, h("a", { href: routes.home() }, ctx.t("common.backToWorkspace"))),
    );
  } catch (err) {
    if (alive()) mount(container, noticeEl(errorMessage(err)));
  }
}
