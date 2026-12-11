// Newline-delimited JSON-RPC transport over stdio.
import { StringDecoder } from "node:string_decoder";
import type { McpServer } from "./server.ts";

/**
 * Feeds each input line to the server and writes every response followed by "\n".
 * Requests are handled concurrently; resolves once input ends and all pending responses are written.
 */
export function serveStdio(
  server: McpServer,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const decoder = new StringDecoder("utf8");
    const pending = new Set<Promise<void>>();
    let buffer = "";
    let ended = false;

    const finish = (): void => {
      if (ended && pending.size === 0) resolve();
    };

    const dispatch = (raw: string): void => {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.trim() === "") return;
      const task = server
        .handle(line)
        .then((response) => {
          if (response !== null) output.write(`${response}\n`);
        })
        .catch((err: unknown) => {
          process.stderr.write(`${err instanceof Error && err.stack !== undefined ? err.stack : String(err)}\n`);
        })
        .finally(() => {
          pending.delete(task);
          finish();
        });
      pending.add(task);
    };

    const consume = (text: string): void => {
      buffer += text;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        dispatch(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    };

    input.on("data", (chunk: Buffer | string) => {
      consume(typeof chunk === "string" ? chunk : decoder.write(chunk));
    });
    const onEnd = (): void => {
      if (ended) return;
      consume(decoder.end());
      if (buffer !== "") {
        dispatch(buffer);
        buffer = "";
      }
      ended = true;
      finish();
    };
    input.on("end", onEnd);
    input.on("close", onEnd);
    input.on("error", (err: Error) => {
      process.stderr.write(`stdin error: ${err.message}\n`);
      onEnd();
    });
  });
}
