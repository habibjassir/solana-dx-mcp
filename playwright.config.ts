import { defineConfig } from "@playwright/test";

// Each spec starts its own fake RPC server and UI server (see e2e/harness.ts), so there is no webServer here.
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  reporter: "list",
  retries: process.env["CI"] ? 1 : 0,
  workers: 1,
  use: { headless: true, browserName: "chromium" },
});
