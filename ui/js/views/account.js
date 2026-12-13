// @ts-check
// Account page: owner, balance, space, rent status and the decoded value (or a raw hex preview).

import { h, icon, mount } from "../dom.js";
import { currentLocale } from "../i18n.js";
import { formatInt, formatLamports, formatSol } from "../format.js";
import { addressEl, badge, callData, claim, copyButton, errorMessage, kvList, loadingEl, noticeEl, panel, routes, stat, valueTree } from "./explorer.js";

/** @typedef {import("./explorer.js").ViewContext} ViewContext */

const HEX_BYTES_PER_LINE = 32;

/**
 * Hex preview as offset-prefixed lines.
 * @param {string} hex
 */
function hexLines(hex) {
  const width = HEX_BYTES_PER_LINE * 2;
  /** @type {string[]} */
  const lines = [];
  for (let i = 0; i < hex.length; i += width) {
    lines.push(`${(i / 2).toString(16).padStart(4, "0")}  ${hex.slice(i, i + width)}`);
  }
  return lines.join("\n");
}

/**
 * @param {ViewContext} ctx
 * @param {any} decoded
 */
function decodedPanel(ctx, decoded) {
  const locale = currentLocale();
  /** @type {string} */
  let title;
  if (decoded.kind === "anchor") title = ctx.t("account.decoded.anchor", { program: decoded.program, account: decoded.account });
  else if (decoded.kind === "spl-token-mint") title = ctx.t("account.decoded.splMint");
  else if (decoded.kind === "spl-token-account") title = ctx.t("account.decoded.splAccount");
  else title = ctx.t("account.decoded.generic");
  /** @type {string[]} */
  const warnings = decoded.warnings ?? [];
  return panel(
    title,
    valueTree(ctx, decoded.value, { link: true }),
    typeof decoded.extraBytes === "number" && decoded.extraBytes > 0 ? h("p", { class: "muted" }, ctx.t("account.decoded.extraBytes", { count: formatInt(decoded.extraBytes, locale) })) : null,
    warnings.map((w) => h("div", { class: "notice" }, icon("alert"), " ", h("span", null, w))),
  );
}

/**
 * @param {HTMLElement} container
 * @param {{ address: string }} params
 * @param {ViewContext} ctx
 */
export async function renderAccount(container, { address }, ctx) {
  const alive = claim(container);
  mount(container, loadingEl(ctx));
  try {
    /** @type {any} */
    const a = await callData(ctx, "account_decode", { address });
    if (!alive()) return;
    const locale = currentLocale();
    const shown = a.address ?? address;
    const heading = [h("h1", null, ctx.t("account.title")), h("p", null, h("span", { class: "mono" }, shown), copyButton(ctx, shown))];

    if (a.exists === false) {
      mount(
        container,
        heading,
        h("div", { class: "empty" }, h("p", null, ctx.t("account.notFound")), h("p", { class: "muted" }, ctx.t("account.notFoundHint", { slot: formatInt(a.slot, locale) }))),
      );
      return;
    }

    const rentOk = a.rentExempt === true;
    /** @type {any} */
    let data;
    if (a.decoded) data = decodedPanel(ctx, a.decoded);
    else if (a.raw) {
      data = panel(
        ctx.t("account.raw.title"),
        h("p", { class: "muted" }, ctx.t("account.raw.length", { count: formatInt(a.raw.length, locale) })),
        a.raw.hexPreview === "" ? h("div", { class: "empty" }, ctx.t("account.raw.empty")) : h("pre", { class: "logs" }, hexLines(a.raw.hexPreview)),
        a.raw.truncated ? h("p", { class: "muted" }, ctx.t("account.raw.truncated")) : null,
      );
    }

    mount(
      container,
      heading,
      h(
        "div",
        { class: "stats" },
        stat(ctx.t("account.lamports"), formatLamports(a.lamports, locale)),
        stat(ctx.t("account.sol"), ctx.t("common.solUnit", { amount: a.sol ?? formatSol(a.lamports) })),
        stat(ctx.t("account.space"), ctx.t("common.bytes", { count: formatInt(a.space, locale) })),
        stat(ctx.t("account.rent"), rentOk ? badge("success", ctx.t("account.rentExempt"), "check") : badge("warning", ctx.t("account.belowRent"), "alert")),
      ),
      kvList([
        [
          ctx.t("account.owner"),
          [a.ownerName ? h("span", null, a.ownerName, " ") : null, addressEl(ctx, a.owner, { link: true })],
        ],
        [ctx.t("account.executable"), a.executable ? ctx.t("common.yes") : ctx.t("common.no")],
        [ctx.t("account.rentMinimum"), ctx.t("common.lamportsSol", { lamports: formatLamports(a.rentExemptMinimum, locale), sol: formatSol(a.rentExemptMinimum) })],
        [ctx.t("account.slot"), h("span", { class: "mono" }, formatInt(a.slot, locale))],
      ]),
      data,
      (a.notes ?? []).map((/** @type {string} */ note) => h("div", { class: "notice" }, icon("alert"), " ", h("span", null, note))),
      a.textTruncated ? h("p", { class: "muted" }, ctx.t("account.textTruncated")) : null,
      h("p", { class: "muted" }, h("a", { href: routes.home() }, ctx.t("common.backToWorkspace"))),
    );
  } catch (err) {
    if (alive()) mount(container, noticeEl(errorMessage(err)));
  }
}
