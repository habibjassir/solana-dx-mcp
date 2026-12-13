# UI design

Design record for the local web UI (`solana-dx ui`). The visual base and every view follow it.

## Creative brief

- **Product and audience:** a local inspector for developers who test Anchor programs against `solana-test-validator` on their own machine.
- **Character:** exact, calm, diagnostic.
- **Material world:** a lab instrument bench: graphite enclosures, a fine oscilloscope graticule, blue engineering-notebook ink.
- **Focal moment:** the transaction trace: an error card, then one row per instruction with its compute-unit meter.
- **Signature detail:** monospace instruction indexes (`#0`, `#1`) and hairline compute-unit meters with a tick at 90%.

## Tokens

**Graphite ramp**

| Role | Dark | Light |
| --- | --- | --- |
| Deepest | `#0e0e10` | n/a |
| Page | `#131316` | `#fafafa` |
| Card | `#19191d` | `#ffffff` |
| Raised | `#232328` | `#f1f1f3` |
| Text primary | `#ededef` | `#161618` |
| Text secondary | `#a1a1a8` | `#525258` |
| Text tertiary | `#7d7d85` | `#71717a` |

Hairline borders are the primary text color at 8%.

**Accent (ink blue):** `#6e9cff` dark, `#2f5bd3` light. Used for selection, the active series and the single primary action.

**Semantic** (always paired with an icon and text):

| Meaning | Dark | Light |
| --- | --- | --- |
| Positive | `#4cc38a` | `#15803d` |
| Warning | `#e5a93b` | `#b45309` |
| Negative | `#e5484d` | `#dc2626` |

- **Spacing:** 4 px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64.
- **Radii:** tag 4-6, control 8, card 12, panel 16. Inner radius = outer radius - padding.
- **Type:** IBM Plex Sans (400, 500) for the interface; IBM Plex Mono (400, 500) for addresses, indexes and figures. Scale: 12, 13, 14, 16, 20, 28 px. `tabular-nums` on every figure. Fonts are bundled, never loaded from a CDN.
- **Motion:** `cubic-bezier(0.22, 1, 0.36, 1)`, 120-180 ms, transform, opacity and colors only.
- **Controls:** 36 px tall, 44 px touch targets, visible 2 px focus ring with offset, in the accent.

## Layout

- **App shell:** 264 px sidebar (workspace tree) plus a fluid main area (max 1440 px, 24-32 px padding). Below the tablet breakpoint the sidebar stacks above the main area.
- **Header:** 56 px: product name, validator status dot and text, search (address or signature), locale and theme toggles.
- **Views:**
  - Explorer: program, then instructions, account types, errors and recent failures. Instruction detail shows auto-derived PDAs. Account type detail shows size and validator rent.
  - Transaction: error card, instruction rows, accounts, events, logs.
  - Account: decoded account by address.

## Component classes

The frozen CSS vocabulary: the visual base implements it, views use it.

- `.shell`: app grid (sidebar plus main).
- `.sidebar`: left column holding the workspace tree.
- `.main`: fluid content column.
- `.topbar`: 56 px header bar.
- `.tree`: workspace tree list.
- `.tree__item`: a selectable tree row.
- `.tree__item--active`: the selected tree row (accent marker plus weight, not color alone).
- `.tree__group`: a collapsible group of tree rows.
- `.panel`: large container with a title (16 px radius).
- `.panel__title`: panel heading.
- `.card`: bordered surface for one block of content (12 px radius).
- `.stat`: a single figure with a label.
- `.stat__label`: small muted label of a stat.
- `.stat__value`: the figure, mono and tabular.
- `.kv`: key/value grid.
- `.table`: dense data table.
- `.row`: a list or table row.
- `.row--failed`: a row for a failed item, paired with an icon and text.
- `.mono`: monospace text for addresses and figures.
- `.muted`: secondary text color.
- `.btn`: standard button.
- `.btn--primary`: the single primary action in accent.
- `.btn--ghost`: borderless button.
- `.field`: form field wrapper.
- `.field__label`: field label.
- `.field__input`: text input or select.
- `.badge`: small status tag.
- `.badge--danger`, `.badge--success`, `.badge--warning`, `.badge--neutral`: semantic variants; always contain text.
- `.error-card`: the transaction error summary.
- `.meter`: hairline compute-unit meter.
- `.meter__fill`: filled portion of the meter.
- `.meter__tick`: marker positioned at 90%.
- `.meter--near-limit`: meter above 90%, with a text label.
- `.ix-index`: monospace instruction index (`#n`).
- `.logs`: monospace log block.
- `.empty`: empty state.
- `.notice`: inline informational or warning message.
- `.copy`: copy-to-clipboard button.
- `.status-dot`: validator status indicator.
- `.status-dot--ok`, `.status-dot--down`: status variants, shown next to text.
- `.sr-only`: visually hidden text for screen readers.

## Accessibility and copy rules

- Sentence case. No exclamation marks, no hype, no emoji.
- Color is never the only signal: pair it with an icon and text.
- Full keyboard use, visible focus, 44 px touch targets.
- All text comes from `ui/i18n/{app,views}.{en,es}.json`; both languages keep identical keys.
- No text under 11 px; tabular figures everywhere.

## Security model of the UI server

- Binds to 127.0.0.1 only; `Host` must be `127.0.0.1:<port>` or `localhost:<port>`.
- A random token is printed in the startup URL, then moved to `sessionStorage` and removed from the address bar. API calls send it in `x-solana-dx-token`.
- `POST` requests also require a matching `Origin`.
- Strict CSP: `self` only, no inline scripts or styles.
- Static files come from a fixed map built at startup (`.html .css .js .json .woff2 .txt`); no path traversal.
- Request bodies are size-limited.
- The UI never sends `rpcUrl`; the server uses its own configuration, and shows only the origin of the RPC URL.

## Credits

Design guidance adapted from PreSlop (MIT).
