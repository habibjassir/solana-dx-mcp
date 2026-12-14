// @ts-check
// Workspace explorer: sidebar tree, home, program, instruction, account type, errors and recent transactions pages.
// Also exports the small DOM helpers shared by the other views.

import { h, icon, mount } from "../dom.js";
import { currentLocale } from "../i18n.js";
import { flattenDecoded, formatCode, formatInt, formatLamports, formatSol, parseMissingInputs, relativeTime, shortAddress, toHex } from "../format.js";

/**
 * @typedef {import("../api.js").ToolResult} ToolResult
 * @typedef {import("../api.js").StatusResponse} StatusResponse
 * @typedef {{ callTool: (name: string, input: Record<string, unknown>) => Promise<ToolResult>, t: (key: string, params?: Record<string, string | number>) => string, navigate: (hash: string) => void, status: StatusResponse | null }} ViewContext
 */

// ---- routes ---------------------------------------------------------------------------------

const enc = encodeURIComponent;

export const routes = {
  home: () => "#/",
  /** @param {string} name */
  program: (name) => `#/program/${enc(name)}`,
  /** @param {string} name @param {string} ix */
  instruction: (name, ix) => `#/program/${enc(name)}/ix/${enc(ix)}`,
  /** @param {string} name @param {string} type */
  accountType: (name, type) => `#/program/${enc(name)}/account/${enc(type)}`,
  /** @param {string} name */
  errors: (name) => `#/program/${enc(name)}/errors`,
  /** @param {string} name */
  failures: (name) => `#/program/${enc(name)}/failures`,
  /** @param {string} name */
  recent: (name) => `#/program/${enc(name)}/recent`,
  /** @param {string} signature */
  tx: (signature) => `#/tx/${enc(signature)}`,
  /** @param {string} address */
  account: (address) => `#/account/${enc(address)}`,
};

// ---- shared helpers -------------------------------------------------------------------------

/** A tool answered with isError: the message is the tool's own text. */
export class ToolError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ToolError";
  }
}

/**
 * Calls a tool and returns its structuredContent; throws ApiError (transport) or ToolError (tool failure).
 * @param {ViewContext} ctx
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @returns {Promise<any>}
 */
export async function callData(ctx, name, input) {
  const result = await ctx.callTool(name, input);
  if (result.isError) {
    const text = (result.content ?? []).map((c) => c.text).join("\n").trim();
    throw new ToolError(text === "" ? name : text);
  }
  return result.structuredContent ?? {};
}

/** @param {unknown} err */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

const owners = new WeakMap();

/**
 * Marks this render as the current one for the container. The returned function turns false once
 * another render claims the container, so a slow answer never overwrites a newer page.
 * @param {HTMLElement} container
 */
export function claim(container) {
  const token = {};
  owners.set(container, token);
  return () => owners.get(container) === token;
}

/** @param {ViewContext} ctx */
export function loadingEl(ctx) {
  return h("p", { class: "muted", role: "status" }, ctx.t("common.loading"));
}

/** @param {string} text */
export function noticeEl(text) {
  return h("div", { class: "notice", role: "alert" }, icon("alert"), " ", h("span", null, text));
}

/**
 * @param {"danger" | "success" | "warning" | "neutral"} kind
 * @param {string} text
 * @param {string} [iconName]
 */
export function badge(kind, text, iconName) {
  return h("span", { class: `badge badge--${kind}` }, iconName ? icon(iconName) : null, iconName ? " " : null, text);
}

/**
 * Copy-to-clipboard button for a value.
 * @param {ViewContext} ctx
 * @param {string} text
 */
export function copyButton(ctx, text) {
  const label = ctx.t("common.copy");
  const btn = h("button", { type: "button", class: "copy btn btn--ghost", "aria-label": label, title: label }, icon("copy"));
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  btn.addEventListener("click", async () => {
    try {
      await globalThis.navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    const done = ctx.t("common.copied");
    mount(btn, icon("check"));
    btn.setAttribute("aria-label", done);
    btn.setAttribute("title", done);
    clearTimeout(timer);
    timer = setTimeout(() => {
      mount(btn, icon("copy"));
      btn.setAttribute("aria-label", label);
      btn.setAttribute("title", label);
    }, 1500);
  });
  return btn;
}

/**
 * Monospace address with a copy button, optionally a link to the account page.
 * @param {ViewContext} ctx
 * @param {string} address
 * @param {{ link?: boolean }} [options]
 */
export function addressEl(ctx, address, options = {}) {
  const text = options.link ? h("a", { href: routes.account(address), class: "mono" }, address) : h("span", { class: "mono" }, address);
  return h("span", null, text, copyButton(ctx, address));
}

/**
 * Key/value grid from [label, node] pairs.
 * @param {[string, any][]} pairs
 */
export function kvList(pairs) {
  return h("dl", { class: "kv" }, pairs.map(([k, v]) => [h("dt", { class: "muted" }, k), h("dd", null, v)]));
}

/**
 * Short address in monospace (full value as tooltip) with a copy button, for table cells.
 * @param {ViewContext} ctx
 * @param {string} address
 * @param {{ link?: boolean, href?: string }} [options]
 */
export function shortAddressEl(ctx, address, options = {}) {
  const text = shortAddress(address);
  const href = options.href ?? (options.link ? routes.account(address) : null);
  const label = href ? h("a", { href, class: "mono", title: address }, text) : h("span", { class: "mono", title: address }, text);
  return h("span", { class: "addr" }, label, copyButton(ctx, address));
}

/**
 * Dense table. `columns` gives one cell class per column ("cell--num", "cell--addr", "cell--wrap");
 * `failed` marks rows by index with the failed-row class.
 * @param {string[]} headers
 * @param {any[][]} rows
 * @param {{ columns?: string[], failed?: boolean[] }} [options]
 */
export function table(headers, rows, options = {}) {
  const columns = options.columns ?? [];
  const cls = (/** @type {number} */ i) => columns[i] || null;
  return h(
    "table",
    { class: "table" },
    h("thead", null, h("tr", null, headers.map((text, i) => h("th", { scope: "col", class: cls(i) }, text)))),
    h("tbody", null, rows.map((cells, r) => h("tr", { class: options.failed?.[r] ? "table__row--failed" : null }, cells.map((c, i) => h("td", { class: cls(i) }, c))))),
  );
}

/**
 * @param {string} title
 * @param {...any} children
 */
export function panel(title, ...children) {
  return h("section", { class: "panel" }, h("h2", { class: "panel__title" }, title), ...children);
}

/**
 * @param {string} label
 * @param {any} value
 * @param {boolean} [mono]  only for addresses and indexes
 * @param {any} [sub]  optional secondary line (date, relative time, SOL amount)
 */
export function stat(label, value, mono = false, sub = null) {
  return h(
    "div",
    { class: "stat" },
    h("span", { class: "stat__label" }, label),
    h("span", { class: mono ? "stat__value mono" : "stat__value" }, value),
    sub ? h("span", { class: "stat__sub" }, sub) : null,
  );
}

/**
 * Text with `code` segments rendered as code elements; unmatched backticks stay text.
 * @param {string} text
 */
export function richText(text) {
  const parts = String(text).split("`");
  if (parts.length < 3) return [text];
  // An odd count of backticks leaves the last one unmatched: fold it back into text.
  if (parts.length % 2 === 0) parts.splice(parts.length - 2, 2, `${parts[parts.length - 2]}\`${parts[parts.length - 1]}`);
  /** @type {any[]} */
  const out = [];
  parts.forEach((part, i) => {
    if (i % 2 === 1) out.push(h("code", { class: "mono" }, part));
    else if (part !== "") out.push(part);
  });
  return out;
}

/**
 * Row of stat cards.
 * @param {...any} stats
 */
export function stats(...stats) {
  return h("div", { class: "stats" }, ...stats);
}

/**
 * Runs `load` for a container with a loading state, ignoring stale results and turning failures into a notice.
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 * @param {() => Promise<any>} load  resolves to the nodes to mount
 */
async function page(container, ctx, load) {
  const alive = claim(container);
  mount(container, loadingEl(ctx));
  try {
    const content = await load();
    if (alive()) mount(container, content);
  } catch (err) {
    if (alive()) mount(container, noticeEl(errorMessage(err)));
  }
}

/**
 * @param {ViewContext} ctx
 * @param {string} name
 * @param {string} [section]
 */
function breadcrumb(ctx, name, section) {
  return h(
    "p",
    { class: "muted" },
    h("a", { href: routes.home() }, ctx.t("common.workspace")),
    " / ",
    section ? h("a", { href: routes.program(name) }, name) : h("span", null, name),
    section ? [" / ", h("span", null, section)] : null,
  );
}

/** @param {ViewContext} ctx @param {string} name */
function programIdl(ctx, name) {
  return callData(ctx, "anchor_get_idl", { program: name });
}

/** @param {string[] | undefined} docs */
function docsBlock(docs) {
  return docs && docs.length > 0 ? h("div", null, docs.map((line) => h("p", { class: "muted" }, richText(line)))) : null;
}

// ---- sidebar --------------------------------------------------------------------------------

/** Programs whose group is open, kept across re-renders. */
const expanded = new Set();
/** @type {HTMLElement | null} */
let sidebarRoot = null;
let listening = false;
let idCounter = 0;

function currentRoute() {
  const hash = globalThis.location?.hash ?? "";
  return hash === "" || hash === "#" ? "#/" : hash;
}

/** Marks the tree row of the current route. */
function markActive() {
  if (!sidebarRoot) return;
  const route = currentRoute();
  for (const link of sidebarRoot.querySelectorAll("a[data-route]")) {
    const active = link.getAttribute("data-route") === route;
    link.classList.toggle("tree__item--active", active);
    if (active) {
      link.setAttribute("aria-current", "page");
      const group = link.closest(".tree__group");
      if (group) {
        expanded.add(group.getAttribute("data-program") ?? "");
        setGroupOpen(group, true);
      }
    } else link.removeAttribute("aria-current");
  }
}

/**
 * Shows or hides a program group and keeps its toggle button in sync.
 * @param {Element} group
 * @param {boolean} open
 */
function setGroupOpen(group, open) {
  const toggle = group.querySelector(".tree__toggle");
  const body = group.querySelector(".tree__body");
  if (!toggle || !body) return;
  body.toggleAttribute("hidden", !open);
  const name = group.getAttribute("data-program") ?? "";
  const label = toggleLabel(open, name);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("title", label);
  mount(/** @type {HTMLElement} */ (toggle), icon(open ? "chevron-down" : "chevron-right"));
}

/** Translator for the toggle labels, set when the sidebar is rendered. */
/** @type {ViewContext["t"] | null} */
let translate = null;

/**
 * @param {boolean} open
 * @param {string} name
 */
function toggleLabel(open, name) {
  if (!translate) return name;
  return translate(open ? "explorer.sidebar.collapse" : "explorer.sidebar.expand", { name });
}

/**
 * @param {ViewContext} ctx
 * @param {string} href
 * @param {string} text
 * @param {boolean} [mono]
 */
function treeLink(ctx, href, text, mono = false) {
  return h("a", { href, class: "tree__item", dataset: { route: href } }, mono ? h("span", { class: "mono" }, text) : text);
}

/**
 * @param {ViewContext} ctx
 * @param {{ name: string }} program
 * @param {any | null} idl  summary, or null when it could not be read
 */
function programGroup(ctx, program, idl) {
  const name = program.name;
  const id = `tree-group-${++idCounter}`;
  const route = currentRoute();
  const prefix = routes.program(name);
  if (route === prefix || route.startsWith(`${prefix}/`)) expanded.add(name);
  const open = expanded.has(name);

  const body = h("div", { id, class: "tree__body", hidden: !open });
  if (idl) {
    /** @type {any[]} */
    const items = [];
    const section = (/** @type {string} */ label, /** @type {any[]} */ links) => {
      if (links.length === 0) return;
      items.push(h("span", { class: "tree__label" }, label), h("ul", { class: "tree" }, links.map((l) => h("li", null, l))));
    };
    section(
      ctx.t("explorer.sidebar.instructions"),
      (idl.instructions ?? []).map((/** @type {{ name: string }} */ ix) => treeLink(ctx, routes.instruction(name, ix.name), ix.name, true)),
    );
    section(
      ctx.t("explorer.sidebar.accountTypes"),
      (idl.accounts ?? []).map((/** @type {string} */ type) => treeLink(ctx, routes.accountType(name, type), type, true)),
    );
    items.push(
      h("ul", { class: "tree" }, [
        h("li", null, treeLink(ctx, routes.errors(name), ctx.t("explorer.sidebar.errors", { count: (idl.errors ?? []).length }))),
        h("li", null, treeLink(ctx, routes.recent(name), ctx.t("explorer.sidebar.recent"))),
      ]),
    );
    mount(body, items);
  } else {
    mount(body, h("p", { class: "muted" }, ctx.t("explorer.sidebar.noIdl")));
  }

  const toggle = h("button", { type: "button", class: "tree__toggle", "aria-expanded": String(open), "aria-controls": id });
  const group = h("li", { class: "tree__group", dataset: { program: name } }, h("div", { class: "tree__head" }, toggle, treeLink(ctx, prefix, name, true)), body);
  setGroupOpen(group, open);
  toggle.addEventListener("click", () => {
    const next = body.hasAttribute("hidden");
    if (next) expanded.add(name);
    else expanded.delete(name);
    setGroupOpen(group, next);
  });
  return group;
}

/**
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 */
export async function renderSidebar(container, ctx) {
  const alive = claim(container);
  translate = ctx.t;
  mount(container, loadingEl(ctx));
  try {
    const list = await callData(ctx, "anchor_list_programs", {});
    /** @type {{ name: string, idl: string | null }[]} */
    const programs = list.programs ?? [];
    const summaries = await Promise.all(
      programs.map(async (p) => {
        if (p.idl === null) return null;
        try {
          return await programIdl(ctx, p.name);
        } catch {
          return null;
        }
      }),
    );
    if (!alive()) return;
    if (programs.length === 1 && programs[0]) expanded.add(programs[0].name);
    const tree = h(
      "nav",
      { "aria-label": ctx.t("explorer.sidebar.label") },
      h("ul", { class: "tree" }, h("li", null, treeLink(ctx, routes.home(), ctx.t("explorer.sidebar.home"))), programs.map((p, i) => programGroup(ctx, p, summaries[i] ?? null))),
      programs.length === 0 ? h("p", { class: "muted" }, ctx.t("explorer.sidebar.noPrograms")) : null,
    );
    mount(container, tree);
    sidebarRoot = container;
    if (!listening) {
      listening = true;
      globalThis.addEventListener("hashchange", markActive);
    }
    markActive();
  } catch (err) {
    if (alive()) mount(container, noticeEl(errorMessage(err)));
  }
}

// ---- home -----------------------------------------------------------------------------------

/**
 * @param {HTMLElement} container
 * @param {Record<string, string>} _params
 * @param {ViewContext} ctx
 */
export async function renderHome(container, _params, ctx) {
  await page(container, ctx, async () => {
    const locale = currentLocale();
    /** @type {any[]} */
    let programs = [];
    /** @type {any} */
    let problem = null;
    try {
      programs = (await callData(ctx, "anchor_list_programs", {})).programs ?? [];
    } catch (err) {
      problem = noticeEl(errorMessage(err));
    }
    const rpc = ctx.status?.rpc;
    const healthy = rpc?.healthy === true;
    const validator = rpc
      ? h("span", null, h("span", { class: `status-dot ${healthy ? "status-dot--ok" : "status-dot--down"}` }), " ", healthy ? ctx.t("explorer.home.validatorUp") : ctx.t("explorer.home.validatorDown"))
      : ctx.t("explorer.home.validatorUnknown");
    return [
      h("h1", null, ctx.t("explorer.home.title")),
      problem,
      stats(stat(ctx.t("explorer.home.programs"), formatInt(programs.length, locale)), stat(ctx.t("explorer.home.validator"), validator)),
      rpc ? h("p", { class: "muted" }, ctx.t("explorer.home.rpcOrigin"), " ", h("span", { class: "mono" }, rpc.url)) : null,
      h("p", { class: "muted" }, ctx.t("explorer.home.searchHint")),
      programs.length > 0
        ? panel(
            ctx.t("explorer.home.programList"),
            table(
              [ctx.t("explorer.table.program"), ctx.t("explorer.table.address"), ctx.t("explorer.table.idl")],
              programs.map((p) => [
                h("a", { href: routes.program(p.name), class: "mono" }, p.name),
                Object.keys(p.addresses ?? {}).length > 0 ? shortAddressEl(ctx, String(Object.values(p.addresses)[0])) : h("span", { class: "muted" }, ctx.t("explorer.home.noAddress")),
                p.idl ? badge("success", ctx.t("explorer.home.idlBuilt"), "check") : badge("warning", ctx.t("explorer.home.idlMissing"), "alert"),
              ]),
              { columns: ["", "cell--addr", ""] },
            ),
          )
        : problem
          ? null
          : h("div", { class: "empty" }, ctx.t("explorer.home.noPrograms")),
    ];
  });
}

// ---- program --------------------------------------------------------------------------------

/**
 * @param {HTMLElement} container
 * @param {{ name: string }} params
 * @param {ViewContext} ctx
 */
export async function renderProgram(container, { name }, ctx) {
  await page(container, ctx, async () => {
    const locale = currentLocale();
    const idl = await programIdl(ctx, name);
    /** @type {{ name: string, args: string[], accounts: string[] }[]} */
    const instructions = idl.instructions ?? [];
    /** @type {string[]} */
    const accounts = idl.accounts ?? [];
    /** @type {string[]} */
    const events = idl.events ?? [];
    const errors = idl.errors ?? [];
    return [
      breadcrumb(ctx, name),
      h("h1", null, h("span", { class: "mono" }, idl.name ?? name), " ", badge("neutral", `v${idl.version}`)),
      idl.address ? h("p", null, addressEl(ctx, idl.address)) : h("p", { class: "muted" }, ctx.t("explorer.program.noAddress")),
      stats(
        stat(ctx.t("explorer.program.instructions"), formatInt(instructions.length, locale)),
        stat(ctx.t("explorer.program.accountTypes"), formatInt(accounts.length, locale)),
        stat(ctx.t("explorer.program.events"), formatInt(events.length, locale)),
        stat(ctx.t("explorer.program.errors"), formatInt(errors.length, locale)),
      ),
      panel(
        ctx.t("explorer.program.instructions"),
        instructions.length === 0
          ? h("div", { class: "empty" }, ctx.t("explorer.program.noInstructions"))
          : table(
              [ctx.t("explorer.table.instruction"), ctx.t("explorer.table.arguments"), ctx.t("explorer.table.accounts")],
              instructions.map((ix) => [
                h("a", { href: routes.instruction(name, ix.name), class: "mono" }, ix.name),
                h("span", { class: "mono" }, ix.args.length > 0 ? ix.args.join(", ") : ctx.t("common.none")),
                h("span", { class: "mono" }, formatInt(ix.accounts.length, locale)),
              ]),
              { columns: ["", "cell--wrap", "cell--num"] },
            ),
      ),
      panel(
        ctx.t("explorer.program.accountTypes"),
        accounts.length === 0
          ? h("div", { class: "empty" }, ctx.t("explorer.program.noAccountTypes"))
          : h("ul", null, accounts.map((type) => h("li", null, h("a", { href: routes.accountType(name, type), class: "mono" }, type)))),
      ),
      events.length > 0 ? panel(ctx.t("explorer.program.events"), h("ul", null, events.map((e) => h("li", null, h("span", { class: "mono" }, e))))) : null,
      h(
        "p",
        null,
        h("a", { href: routes.errors(name) }, ctx.t("explorer.program.viewErrors", { count: errors.length })),
        " · ",
        h("a", { href: routes.recent(name) }, ctx.t("explorer.program.viewRecent")),
      ),
    ];
  });
}

// ---- instruction ----------------------------------------------------------------------------

/**
 * Collects non-empty values of a name -> input map.
 * @param {Record<string, string>} values
 */
function nonEmpty(values) {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ""));
}

/**
 * Derived address of one PDA account, with fields for the inputs that are missing.
 * @param {ViewContext} ctx
 * @param {string} program
 * @param {string} ixName
 * @param {{ name: string }} acc
 */
function pdaCell(ctx, program, ixName, acc) {
  const root = h("div", null);
  /** @type {Record<string, string>} */
  const args = {};
  /** @type {Record<string, string>} */
  const accounts = {};

  /** @param {NonNullable<ReturnType<typeof parseMissingInputs>>} missing */
  function form(missing) {
    /** @type {{ kind: "arg" | "account", key: string, type: string, input: HTMLElement }[]} */
    const inputs = [];
    const field = (/** @type {"arg" | "account"} */ kind, /** @type {{ key: string, type: string }} */ m) => {
      const id = `pda-input-${++idCounter}`;
      const store = kind === "arg" ? args : accounts;
      const input = h("input", { id, type: "text", class: "field__input mono", autocomplete: "off", spellcheck: "false", value: store[m.key] ?? "" });
      inputs.push({ kind, key: m.key, type: m.type, input });
      const label = kind === "arg" ? ctx.t("explorer.pda.argLabel", { name: m.key, type: m.type || "?" }) : ctx.t("explorer.pda.accountLabel", { name: m.key });
      return h("div", { class: "field" }, h("label", { class: "field__label", for: id }, label), input);
    };
    const onSubmit = (/** @type {Event} */ event) => {
      event.preventDefault();
      for (const { kind, key, input } of inputs) (kind === "arg" ? args : accounts)[key] = /** @type {HTMLInputElement} */ (input).value;
      void run();
    };
    return h(
      "form",
      { onSubmit },
      h("p", { class: "muted" }, ctx.t("explorer.pda.needsInputs")),
      missing.args.map((m) => field("arg", m)),
      missing.accounts.map((m) => field("account", m)),
      h("button", { type: "submit", class: "btn" }, ctx.t("explorer.pda.derive")),
    );
  }

  async function run() {
    mount(root, h("span", { class: "muted", role: "status" }, ctx.t("explorer.pda.deriving")));
    try {
      /** @type {Record<string, unknown>} */
      const input = { program, instruction: ixName, account: acc.name };
      const a = nonEmpty(args);
      const b = nonEmpty(accounts);
      if (Object.keys(a).length > 0) input["args"] = a;
      if (Object.keys(b).length > 0) input["accounts"] = b;
      const data = await callData(ctx, "pda_from_idl", input);
      /** @type {{ description: string, hex: string, source?: string }[]} */
      const seeds = data.seeds ?? [];
      const onchain = seeds.some((s) => s.source === "onchain");
      mount(
        root,
        h("div", null, addressEl(ctx, data.address, { link: true }), " ", badge("neutral", ctx.t("explorer.pda.bump", { bump: data.bump }))),
        onchain ? h("p", { class: "muted" }, ctx.t("explorer.pda.onchainNote")) : null,
        seeds.length > 0
          ? h(
              "details",
              null,
              h("summary", null, ctx.t("explorer.pda.seeds")),
              h("ol", null, seeds.map((s) => h("li", null, h("span", { class: "mono" }, s.description), s.source === "onchain" ? [" ", h("span", { class: "muted" }, ctx.t("explorer.pda.fromValidator"))] : null, " ", h("span", { class: "muted mono" }, s.hex === "" ? ctx.t("common.empty") : s.hex)))),
            )
          : null,
      );
    } catch (err) {
      const missing = err instanceof ToolError ? parseMissingInputs(err.message) : null;
      if (missing) mount(root, form(missing));
      else mount(root, noticeEl(errorMessage(err)));
    }
  }

  void run();
  return root;
}

/**
 * @param {HTMLElement} container
 * @param {{ name: string, ix: string }} params
 * @param {ViewContext} ctx
 */
export async function renderInstruction(container, { name, ix }, ctx) {
  await page(container, ctx, async () => {
    const data = await callData(ctx, "anchor_get_idl", { program: name, section: "instructions", name: ix });
    /** @type {any} */
    const entry = data.entry ?? {};
    const ixName = String(entry.name ?? ix);
    /** @type {{ name: string, type: string }[]} */
    const args = entry.args ?? [];
    /** @type {any[]} */
    const accounts = entry.accounts ?? [];
    const signature = `${ixName}(${args.map((a) => `${a.name}: ${a.type}`).join(", ")})${entry.returns ? ` -> ${entry.returns}` : ""}`;

    const accountRows = accounts.map((acc) => {
      /** @type {any} */
      let address;
      if (acc.address) address = [h("span", { class: "muted" }, ctx.t("explorer.instruction.fixedAddress")), " ", addressEl(ctx, acc.address, { link: true })];
      else if (acc.pda) address = [pdaCell(ctx, name, ixName, acc), h("p", { class: "muted" }, ctx.t("explorer.instruction.seeds", { seeds: acc.pda.seeds }))];
      else address = h("span", { class: "muted" }, ctx.t("explorer.instruction.callerSupplied"));
      return [
        [h("span", { class: "mono" }, acc.name), docsBlock(acc.docs)],
        [
          acc.writable ? badge("neutral", ctx.t("common.writable")) : badge("neutral", ctx.t("common.readonly")),
          " ",
          acc.signer ? badge("neutral", ctx.t("common.signer")) : null,
          acc.optional ? [" ", badge("neutral", ctx.t("common.optional"))] : null,
          acc.pda ? [" ", badge("neutral", ctx.t("explorer.instruction.pda"))] : null,
        ],
        address,
      ];
    });

    return [
      breadcrumb(ctx, name, ixName),
      h("h1", { class: "mono" }, signature),
      docsBlock(entry.docs),
      args.length > 0
        ? panel(ctx.t("explorer.instruction.arguments"), table([ctx.t("explorer.table.name"), ctx.t("explorer.table.type")], args.map((a) => [h("span", { class: "mono" }, a.name), h("span", { class: "mono" }, a.type)])))
        : null,
      panel(
        ctx.t("explorer.instruction.accounts"),
        accounts.length === 0 ? h("div", { class: "empty" }, ctx.t("explorer.instruction.noAccounts")) : table([ctx.t("explorer.table.name"), ctx.t("explorer.table.flags"), ctx.t("explorer.table.address")], accountRows, { columns: ["", "", "cell--wrap"] }),
      ),
    ];
  });
}

// ---- account type ---------------------------------------------------------------------------

/**
 * @param {ViewContext} ctx
 * @param {any} rent  rent_calculate structuredContent
 * @param {(dynamicBytes: number) => void} recalc
 */
function rentPanel(ctx, rent, recalc) {
  const locale = currentLocale();
  /** @type {any} */
  const space = rent.space ?? {};
  const fromValidator = rent.source === "rpc";
  /** @type {{ path: string, type: string }[]} */
  const dynamicFields = space.dynamicFields ?? [];
  const inputId = `rent-dynamic-${++idCounter}`;
  const input = h("input", { id: inputId, type: "number", min: "0", step: "1", class: "field__input mono", value: "0", inputmode: "numeric" });
  const recalcForm =
    dynamicFields.length > 0
      ? h(
          "form",
          {
            onSubmit: (/** @type {Event} */ event) => {
              event.preventDefault();
              const n = Number.parseInt(/** @type {HTMLInputElement} */ (input).value, 10);
              recalc(Number.isFinite(n) && n >= 0 ? n : 0);
            },
          },
          h("div", { class: "field" }, h("label", { class: "field__label", for: inputId }, ctx.t("explorer.account.dynamicBytes")), input),
          h("button", { type: "submit", class: "btn" }, ctx.t("explorer.account.recalculate")),
        )
      : null;
  return [
    stats(
      stat(ctx.t("explorer.account.dataSize"), ctx.t("common.bytes", { count: formatInt(rent.dataLen, locale) })),
      stat(ctx.t("explorer.account.rentLamports"), ctx.t("common.lamportsUnit", { count: formatLamports(rent.lamports, locale) })),
      stat(ctx.t("explorer.account.rentSol"), ctx.t("common.solUnit", { amount: formatSol(rent.lamports) })),
    ),
    h(
      "p",
      null,
      fromValidator ? badge("success", ctx.t("explorer.account.sourceValidator"), "check") : badge("warning", ctx.t("explorer.account.sourceEstimate"), "alert"),
      " ",
      h("span", { class: "muted" }, fromValidator ? ctx.t("explorer.account.sourceValidatorNote", { origin: String(rent.rpcUrl ?? "") }) : ctx.t("explorer.account.sourceEstimateNote")),
    ),
    recalcForm,
    (rent.notes ?? []).map((/** @type {string} */ note) => h("p", { class: "muted" }, note)),
  ];
}

/**
 * @param {HTMLElement} container
 * @param {{ name: string, type: string }} params
 * @param {ViewContext} ctx
 */
export async function renderAccountType(container, { name, type }, ctx) {
  await page(container, ctx, async () => {
    const locale = currentLocale();
    const data = await callData(ctx, "anchor_get_idl", { program: name, section: "accounts", name: type });
    /** @type {any} */
    const entry = data.entry ?? {};
    const typeName = String(entry.name ?? type);
    /** @type {any[]} */
    const fields = Array.isArray(entry.fields) ? entry.fields : [];

    const rentBody = h("div", null, h("p", { class: "muted", role: "status" }, ctx.t("common.loading")));
    /** @param {number} [dynamicBytes] */
    const loadRent = async (dynamicBytes) => {
      mount(rentBody, h("p", { class: "muted", role: "status" }, ctx.t("common.loading")));
      try {
        /** @type {Record<string, unknown>} */
        const input = { program: name, account: typeName };
        if (dynamicBytes !== undefined && dynamicBytes > 0) input["dynamicBytes"] = dynamicBytes;
        mount(rentBody, rentPanel(ctx, await callData(ctx, "rent_calculate", input), loadRent));
      } catch (err) {
        mount(rentBody, noticeEl(errorMessage(err)));
      }
    };
    void loadRent();

    return [
      breadcrumb(ctx, name, typeName),
      h("h1", { class: "mono" }, typeName),
      docsBlock(entry.docs),
      entry.serialization === "bytemuck" || entry.serialization === "bytemuckunsafe" ? h("p", null, badge("neutral", ctx.t("explorer.account.zeroCopy"))) : null,
      Array.isArray(entry.discriminator) ? h("p", { class: "muted" }, ctx.t("explorer.account.discriminator"), " ", h("span", { class: "mono" }, `[${entry.discriminator.join(", ")}]`)) : null,
      panel(
        ctx.t("explorer.account.fields"),
        fields.length === 0
          ? h("div", { class: "empty" }, ctx.t("explorer.account.noFields"))
          : table(
              [ctx.t("explorer.table.name"), ctx.t("explorer.table.type")],
              fields.map((f) => (typeof f === "string" ? [h("span", { class: "muted" }, ctx.t("explorer.account.unnamed")), h("span", { class: "mono" }, f)] : [h("span", { class: "mono" }, f.name), h("span", { class: "mono" }, f.type)])),
            ),
      ),
      panel(ctx.t("explorer.account.sizeAndRent"), rentBody),
      h("p", { class: "muted" }, ctx.t("explorer.account.layoutNote", { count: formatInt(fields.length, locale) })),
    ];
  });
}

// ---- errors ---------------------------------------------------------------------------------

/**
 * @param {HTMLElement} container
 * @param {{ name: string }} params
 * @param {ViewContext} ctx
 */
export async function renderErrors(container, { name }, ctx) {
  await page(container, ctx, async () => {
    const locale = currentLocale();
    const data = await callData(ctx, "anchor_get_idl", { program: name, section: "errors" });
    /** @type {{ code: number, name: string, msg?: string }[]} */
    const entries = data.entries ?? [];
    return [
      breadcrumb(ctx, name, ctx.t("explorer.errors.title")),
      h("h1", null, ctx.t("explorer.errors.title")),
      entries.length === 0
        ? h("div", { class: "empty" }, ctx.t("explorer.errors.empty"))
        : table(
            [ctx.t("explorer.table.code"), ctx.t("explorer.table.name"), ctx.t("explorer.table.message")],
            entries.map((e) => [
              h("span", { class: "mono" }, formatCode(e.code), " ", h("span", { class: "muted" }, `(${toHex(e.code)})`)),
              h("span", { class: "mono" }, e.name),
              e.msg ?? h("span", { class: "muted" }, ctx.t("common.none")),
            ]),
            { columns: ["cell--num", "", "cell--wrap"] },
          ),
    ];
  });
}

// ---- recent transactions --------------------------------------------------------------------

/**
 * @param {HTMLElement} container
 * @param {{ name: string }} params
 * @param {ViewContext} ctx
 * @param {"all" | "success" | "failed"} [initial]
 */
export async function renderRecent(container, { name }, ctx, initial = "all") {
  const alive = claim(container);
  const locale = currentLocale();
  /** @type {"all" | "success" | "failed"} */
  let filter = initial;
  const filters = /** @type {const} */ (["all", "success", "failed"]);
  const body = h("div", null);
  const bar = h("div", { class: "filter", role: "group", "aria-label": ctx.t("explorer.recent.filter") });

  function drawBar() {
    mount(
      bar,
      filters.map((f) => {
        const btn = h("button", { type: "button", class: f === filter ? "btn" : "btn btn--ghost", "aria-pressed": String(f === filter) }, ctx.t(`explorer.recent.${f}`));
        btn.addEventListener("click", () => {
          if (f === filter) return;
          filter = f;
          drawBar();
          void load();
        });
        return btn;
      }),
    );
  }

  async function load() {
    const mine = filter;
    mount(body, loadingEl(ctx));
    try {
      const data = await callData(ctx, "tx_recent", { program: name, status: mine });
      if (!alive() || mine !== filter) return;
      /** @type {{ signature: string, slot: number, blockTime: number | null, status: "success" | "failed", error?: string }[]} */
      const txs = data.transactions ?? [];
      const now = Date.now();
      const emptyKey = mine === "all" ? "emptyAll" : mine === "success" ? "emptySuccess" : "emptyFailed";
      mount(
        body,
        h("p", { class: "muted" }, ctx.t("explorer.recent.scanned", { count: formatInt(data.scanned ?? 0, locale) })),
        txs.length === 0
          ? h("div", { class: "empty" }, ctx.t(`explorer.recent.${emptyKey}`))
          : table(
              [ctx.t("explorer.table.signature"), ctx.t("explorer.table.slot"), ctx.t("explorer.table.time"), ctx.t("explorer.table.status"), ctx.t("explorer.table.error")],
              txs.map((tx) => [
                shortAddressEl(ctx, tx.signature, { href: routes.tx(tx.signature) }),
                h("span", { class: "mono" }, formatInt(tx.slot, locale)),
                tx.blockTime === null ? h("span", { class: "muted" }, ctx.t("common.unknown")) : relativeTime(tx.blockTime, now, locale),
                tx.status === "failed" ? badge("danger", ctx.t("explorer.recent.statusFailed"), "alert") : badge("success", ctx.t("explorer.recent.statusSuccess"), "check"),
                tx.error ? h("span", null, tx.error) : h("span", { class: "muted" }, ctx.t("common.none")),
              ]),
              { columns: ["cell--addr", "cell--num", "", "", "cell--wrap"], failed: txs.map((tx) => tx.status === "failed") },
            ),
      );
    } catch (err) {
      if (alive() && mine === filter) mount(body, noticeEl(errorMessage(err)));
    }
  }

  drawBar();
  mount(container, breadcrumb(ctx, name, ctx.t("explorer.recent.title")), h("h1", null, ctx.t("explorer.recent.title")), bar, body);
  await load();
}

/**
 * Old failures route: the same page with the Failed filter.
 * @param {HTMLElement} container
 * @param {{ name: string }} params
 * @param {ViewContext} ctx
 */
export async function renderFailures(container, params, ctx) {
  await renderRecent(container, params, ctx, "failed");
}

// Exported for the other views: flattened value rows rendered as a key/value grid.
/**
 * @param {ViewContext} ctx
 * @param {unknown} value
 * @param {{ link?: boolean }} [options]
 */
export function valueTree(ctx, value, options = {}) {
  const rows = flattenDecoded(value);
  const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  return kvList(
    rows.map((row) => {
      const v = row.value;
      /** @type {any} */
      let node;
      if (typeof v === "string" && base58.test(v)) node = addressEl(ctx, v, { link: options.link });
      else if (v === null) node = h("span", { class: "muted" }, ctx.t("common.null"));
      else if (typeof v === "string") node = h("span", { class: row.truncated ? "muted" : "mono" }, v);
      else node = h("span", { class: "mono" }, String(v));
      return [row.path === "" ? ctx.t("common.value") : row.path, node];
    }),
  );
}
