import { test, expect } from "./harness.ts";

const AUTHORITY = "6kYZhxdntQ2aMyMriD9gGe4NZhQEc1f8FM3ZwfCPoWGi";
const COUNTER_PDA = "2Xc4oQ5aetAL1xSc2pxgo9Xxe3zHzaC7YgbA77STmxFr";
const GAUGE = "47m2ATByovANhAhegYcWQF2G3h1TvJtXDXBf91mdeWRx";

test("home shows the program and the running validator", async ({ page, app }) => {
  await page.goto(app.url);
  await expect(page.getByRole("heading", { level: 1, name: "Workspace" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "counter" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Validator running" })).toBeVisible();
});

test("sidebar navigation and keyboard-only PDA derivation", async ({ page, app }) => {
  await page.goto(app.url);
  const nav = page.getByRole("navigation", { name: "Workspace programs" });
  await nav.getByRole("link", { name: "increment", exact: true }).click();
  await expect(page).toHaveURL(/#\/program\/counter\/ix\/increment/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("increment");

  const input = page.getByLabel("Account authority (address)");
  await input.focus();
  await page.keyboard.type(AUTHORITY);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Derive" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toContainText(COUNTER_PDA);
});

test("recent transactions list successes and failures and filter them", async ({ page, app }) => {
  await page.goto(`${app.url}#/program/counter/recent`);
  await expect(page.getByRole("heading", { level: 1, name: "Recent transactions" })).toBeVisible();
  const rows = page.getByRole("main").getByRole("row");
  await expect(rows.filter({ hasText: "Succeeded" }).first()).toBeVisible();
  await expect(rows.filter({ hasText: "Failed" }).first()).toBeVisible();

  await page.getByRole("button", { name: "Failed", exact: true }).click();
  await expect(page.getByRole("button", { name: "Failed", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(rows.filter({ hasText: "Succeeded" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "Failed" }).first()).toBeVisible();
});

test("transaction page explains a seeds constraint error with compute meter", async ({ page, app }) => {
  await page.goto(`${app.url}#/tx/${app.signatures["05-increment-wrong-authority"]}`);
  const main = page.getByRole("main");
  await expect(main.getByText("Instruction #0 failed")).toBeVisible();
  await expect(main).toContainText("2006");
  await expect(main).toContainText("ConstraintSeeds");
  await expect(main.getByText("Left", { exact: true }).first()).toBeVisible();
  await expect(main.getByText("Right", { exact: true }).first()).toBeVisible();
  await expect(main.getByRole("img", { name: /^Compute units: .*of the limit$/ })).toBeVisible();
});

test("transaction that exhausts compute shows the near-limit warning", async ({ page, app }) => {
  await page.goto(`${app.url}#/tx/${app.signatures["08-burn-compute-exceeded"]}`);
  await expect(page.getByText("Close to the compute limit: at least 90% used.")).toBeVisible();
});

test("emit_cpi events are marked via CPI", async ({ page, app }) => {
  await page.goto(`${app.url}#/tx/${app.signatures["12-increment-cpi-event"]}`);
  await expect(page.getByRole("main").getByText("via CPI").first()).toBeVisible();
});

test("account page decodes the Gauge fixture", async ({ page, app }) => {
  await page.goto(`${app.url}#/account/${GAUGE}`);
  await expect(page.getByText("Decoded as counter::Gauge")).toBeVisible();
});

test("theme toggle and Spanish locale keep focus on the toggle", async ({ page, app }) => {
  await page.goto(app.url);
  const html = page.locator("html");
  const theme = page.locator("#theme-toggle");
  await expect(theme).toBeVisible();
  const before = await html.getAttribute("data-theme");
  await theme.click();
  const after = await html.getAttribute("data-theme");
  expect(after).not.toBeNull();
  expect(after).not.toBe(before);
  await expect(page.locator("#theme-toggle")).toBeFocused();

  await page.locator("#locale-toggle").click();
  await expect(page.locator("#locale-toggle")).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expect(page.getByRole("status").filter({ hasText: "Validador en ejecución" })).toBeVisible();
});

test.describe("narrow screens", () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test("the navigation toggle opens the tree", async ({ page, app }) => {
    await page.goto(app.url);
    const toggle = page.locator("#nav-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("navigation", { name: "Workspace programs" }).getByRole("link", { name: "Workspace" })).toBeVisible();
  });
});

test("API requests without a token are rejected", async ({ request, app }) => {
  const res = await request.get(`${app.baseUrl}/api/tools`);
  expect(res.status()).toBe(401);
});
