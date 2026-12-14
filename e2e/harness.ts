// Test harness: a fake JSON-RPC server that replays the recorded fixtures plus a real UI server on top of it.
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test as base, expect } from "@playwright/test";
import { allTools } from "../src/tools/index.ts";
import { startUiServer } from "../src/ui/server.ts";

const fixtures = path.join(import.meta.dirname, "..", "test", "fixtures");
const recordedDir = path.join(fixtures, "recorded");

interface RecordedTx {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown };
  transaction: { signatures: string[] };
}

export interface Harness {
  /** UI address including the session token. */
  url: string;
  /** UI address without the token. */
  baseUrl: string;
  /** Recorded transactions by fixture name (file name without extension). */
  signatures: Record<string, string>;
  close(): Promise<void>;
}

function loadRecorded() {
  const txs = new Map<string, RecordedTx>();
  const names: Record<string, string> = {};
  const accounts = new Map<string, unknown>();
  for (const file of readdirSync(recordedDir).sort()) {
    const name = file.replace(/\.json$/, "");
    const raw = JSON.parse(readFileSync(path.join(recordedDir, file), "utf8")) as {
      _recorded: { address?: string };
      transaction?: RecordedTx;
      account?: unknown;
    };
    if (raw.transaction) {
      const sig = raw.transaction.transaction.signatures[0] ?? "";
      txs.set(sig, raw.transaction);
      names[name] = sig;
    } else if (raw.account && raw._recorded.address) {
      accounts.set(raw._recorded.address, raw.account);
    }
  }
  return { txs, names, accounts };
}

export async function startHarness(): Promise<Harness> {
  const { txs, names, accounts } = loadRecorded();
  const signatures = [...txs.entries()]
    .sort((a, b) => b[1].slot - a[1].slot)
    .map(([signature, tx]) => ({ signature, slot: tx.slot, err: tx.meta.err, memo: null, blockTime: tx.blockTime }));

  const rpc = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      let result: unknown = null;
      if (method === "getHealth") result = "ok";
      else if (method === "getVersion") result = { "solana-core": "4.5.0", "feature-set": 1 };
      else if (method === "getSignaturesForAddress") result = signatures;
      else if (method === "getTransaction") result = txs.get(String(params[0])) ?? null;
      else if (method === "getAccountInfo") result = accounts.get(String(params[0])) ?? { context: { slot: 90 }, value: null };
      else if (method === "getMinimumBalanceForRentExemption") result = (128 + Number(params[0])) * 6960;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  });
  await new Promise<void>((resolve) => rpc.listen(0, "127.0.0.1", resolve));
  const rpcUrl = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;

  const ui = await startUiServer({
    port: 0,
    token: randomBytes(16).toString("hex"),
    ctx: { cwd: path.join(fixtures, "workspace-counter"), env: { SOLANA_DX_RPC_URL: rpcUrl } },
    tools: allTools,
  });

  return {
    url: ui.url,
    baseUrl: `http://127.0.0.1:${ui.port}`,
    signatures: names,
    close: async () => {
      await ui.close();
      await new Promise<void>((resolve) => rpc.close(() => resolve()));
    },
  };
}

export const test = base.extend<{ app: Harness }>({
  app: async ({}, use) => {
    const app = await startHarness();
    await use(app);
    await app.close();
  },
});

export { expect };
