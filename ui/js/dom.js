// @ts-check
// The only way views build DOM. Never uses innerHTML: network data stays text.

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [attrs]
 * @param {...any} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "class") {
        if (value != null && value !== false) el.className = String(value);
      } else if (key === "dataset") {
        if (value && typeof value === "object") Object.assign(el.dataset, value);
      } else if (/^on[A-Z]/.test(key)) {
        if (typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) {
        el.setAttribute(key, "");
      } else if (value === false || value == null) {
        // skipped
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }
  append(el, children);
  return el;
}

/**
 * @param {Node} el
 * @param {any[]} children
 */
function append(el, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else if (child instanceof Node) el.appendChild(child);
    else el.appendChild(document.createTextNode(String(child)));
  }
}

/** @param {Node} el */
export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/**
 * @param {Node} el
 * @param {...any} children
 */
export function mount(el, ...children) {
  clear(el);
  append(el, children);
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Shapes per icon: [tag, attributes]. 16px grid, stroke drawn with currentColor. */
/** @type {Record<string, [string, Record<string, string>][]>} */
const ICONS = {
  "chevron-right": [["path", { d: "M6 3.5 10.5 8 6 12.5" }]],
  "chevron-down": [["path", { d: "M3.5 6 8 10.5 12.5 6" }]],
  search: [["circle", { cx: "7", cy: "7", r: "4.5" }], ["path", { d: "m10.5 10.5 3 3" }]],
  copy: [["rect", { x: "5.5", y: "5.5", width: "8", height: "8", rx: "1.5" }], ["path", { d: "M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" }]],
  check: [["path", { d: "m3 8.5 3.25 3.25L13 4.5" }]],
  x: [["path", { d: "m4 4 8 8M12 4l-8 8" }]],
  alert: [["path", { d: "M8 2.5 14 13H2L8 2.5Z" }], ["path", { d: "M8 6.75v3" }], ["path", { d: "M8 11.5v.01" }]],
  circle: [["circle", { cx: "8", cy: "8", r: "5.5" }]],
  sun: [["circle", { cx: "8", cy: "8", r: "2.75" }], ["path", { d: "M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M12.6 3.4l-1 1M4.4 11.6l-1 1" }]],
  moon: [["path", { d: "M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" }]],
  languages: [["path", { d: "M2 4h7M5.5 2.5V4M3.5 4c.4 2 1.6 3.5 3.5 4.5M7.5 4c-.4 2-1.8 3.7-4 4.7" }], ["path", { d: "m8.5 13.5 2.5-6 2.5 6M9.3 11.5h3.4" }]],
  external: [["path", { d: "M9 2.5h4.5V7M13.5 2.5 7.5 8.5" }], ["path", { d: "M11.5 9v3.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H7" }]],
};

/** @param {string} name */
export function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const [tag, attrs] of ICONS[name] ?? []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  return /** @type {any} */ (svg);
}
