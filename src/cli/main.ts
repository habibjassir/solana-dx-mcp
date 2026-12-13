#!/usr/bin/env node
// CLI entry point.
import { createInterface } from "node:readline";
import { allTools } from "../tools/index.ts";
import { VERSION } from "../version.ts";
import { runCli } from "./run.ts";
import { runUi } from "./ui.ts";
import { runValidator } from "./validator.ts";
import type { CliIO } from "./run.ts";

const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY);
let rl: ReturnType<typeof createInterface> | undefined;
let closed = false;

function prompt(question: string): Promise<string | null> {
  if (closed) return Promise.resolve(null);
  rl ??= createInterface({ input: process.stdin, output: process.stdout });
  const r = rl;
  return new Promise((resolve) => {
    const onClose = () => { closed = true; resolve(null); };
    r.once("close", onClose);
    r.question(question, (answer) => { r.off("close", onClose); resolve(answer); });
  });
}

const io: CliIO = {
  stdout: (text) => process.stdout.write(text.endsWith("\n") ? text : `${text}\n`),
  stderr: (text) => process.stderr.write(text.endsWith("\n") ? text : `${text}\n`),
  isTTY,
  prompt,
  color: isTTY && !process.env["NO_COLOR"],
};

const argv = process.argv.slice(2);
const ctx = { cwd: process.cwd(), env: process.env };
// `validator` starts a local container; it is a CLI-only command, never an MCP tool (the server stays read-only).
// `ui` serves the local web UI; it is CLI-only too, the MCP server never starts it.
const code = argv[0] === "validator"
  ? await runValidator(argv.slice(1), ctx, io)
  : argv[0] === "ui"
  ? await runUi(argv.slice(1), ctx, io)
  : await runCli(argv, allTools, ctx, io, { name: "solana-dx", version: VERSION });
rl?.close();
process.exitCode = code;
