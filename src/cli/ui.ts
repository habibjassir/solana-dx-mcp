// `solana-dx ui`: serves the local web UI on 127.0.0.1 and opens it in the browser.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { ToolInputError } from "../mcp/types.ts";
import type { ToolContext } from "../mcp/types.ts";
import { allTools } from "../tools/index.ts";
import { startUiServer } from "../ui/server.ts";
import type { UiServer } from "../ui/server.ts";
import { EXIT_OK, EXIT_TOOL_ERROR, EXIT_USAGE } from "./run.ts";

export interface UiIO {
  stdout(text: string): void;
  stderr(text: string): void;
}

export const DEFAULT_UI_PORT = 4848;

export const UI_USAGE = `Usage: solana-dx ui [options]

Serves the local web UI on http://127.0.0.1:<port> and opens it in your browser.
The URL carries a one-time token; only this machine can reach the server. Press Ctrl+C to stop.

Options:
  --port <n>           Port on 127.0.0.1 (default: ${DEFAULT_UI_PORT}; 0 picks a free port)
  --workspace <path>   Anchor workspace (default: SOLANA_DX_WORKSPACE or the current directory)
  --no-open            Print the URL without opening the browser
  -h, --help           Show this help
`;

export interface UiOptions {
  port: number;
  workspace?: string;
  open: boolean;
}

/** Parses `solana-dx ui` arguments (without the "ui" word). Throws ToolInputError on bad input. */
export function parseUiArgs(argv: string[]): UiOptions {
  const opts: UiOptions = { port: DEFAULT_UI_PORT, open: true };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] as string;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const flag = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);
    const value = (): string => {
      if (inline !== undefined) {
        if (inline === "") throw new ToolInputError(`${flag} needs a value.`);
        return inline;
      }
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new ToolInputError(`${flag} needs a value.`);
      i++;
      return v;
    };
    switch (flag) {
      case "--port": {
        const text = value();
        const port = /^\d{1,5}$/.test(text) ? Number(text) : Number.NaN;
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new ToolInputError(`Invalid --port: ${JSON.stringify(text)}. Use an integer from 0 to 65535 (0 picks a free port).`);
        }
        opts.port = port;
        break;
      }
      case "--workspace":
        opts.workspace = value();
        break;
      case "--no-open":
        if (inline !== undefined) throw new ToolInputError(`${flag} does not take a value.`);
        opts.open = false;
        break;
      default:
        throw new ToolInputError(raw.startsWith("-") ? `Unknown option: ${raw}.` : `Unexpected argument: ${raw}.`);
    }
  }
  return opts;
}

/**
 * Opens `url` with the platform opener, without a shell. On Windows `cmd /c start` is safe here because the
 * URL only contains `http://127.0.0.1:<port>/?token=` plus base64url characters (no cmd metacharacters).
 */
export function openInBrowser(url: string): Promise<void> {
  const [command, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(command, args, { stdio: "ignore", shell: false, detached: true, windowsHide: true });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/** Resolves on the first SIGINT or SIGTERM; `cancel` removes the handlers without resolving. */
function waitForStopSignal(): { stopped: Promise<void>; cancel(): void } {
  let stop = (): void => {};
  const remove = (): void => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  };
  const stopped = new Promise<void>((resolve) => {
    stop = (): void => {
      remove();
      resolve();
    };
  });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return { stopped, cancel: remove };
}

/** `solana-dx ui`: returns the process exit code once the server is stopped with Ctrl+C or SIGTERM. */
export async function runUi(
  argv: string[],
  ctx: ToolContext,
  io: UiIO,
  opener: (url: string) => Promise<void> = openInBrowser,
): Promise<number> {
  if (argv.includes("-h") || argv.includes("--help")) {
    io.stdout(UI_USAGE);
    return EXIT_OK;
  }

  let opts: UiOptions;
  try {
    opts = parseUiArgs(argv);
  } catch (err) {
    if (!(err instanceof ToolInputError)) throw err;
    io.stderr(`Error: ${err.message}\nRun "solana-dx ui --help" for usage.\n`);
    return EXIT_USAGE;
  }

  const token = randomBytes(24).toString("base64url");
  // Register the signal handlers before listening so an early Ctrl+C still closes the server.
  const signal = waitForStopSignal();
  let server: UiServer;
  try {
    server = await startUiServer({
      port: opts.port,
      token,
      ...(opts.workspace === undefined ? {} : { workspace: opts.workspace }),
      ctx,
      tools: allTools,
    });
  } catch (err) {
    signal.cancel();
    const code = (err as NodeJS.ErrnoException).code;
    io.stderr(
      code === "EADDRINUSE"
        ? `Error: port ${opts.port} is already in use. Try --port 0 for a free port.\n`
        : `Error: cannot start the UI server: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return EXIT_TOOL_ERROR;
  }

  io.stdout(`solana-dx UI running at ${server.url}\nPress Ctrl+C to stop.\n`);
  if (opts.open) {
    try {
      await opener(server.url);
    } catch {
      io.stderr("Could not open the browser; open the URL above manually.\n");
    }
  }

  await signal.stopped;
  await server.close();
  io.stdout("UI server stopped.\n");
  return EXIT_OK;
}
