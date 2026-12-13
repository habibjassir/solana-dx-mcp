// Minimal read-only Solana JSON-RPC client over global fetch.
import { DEFAULT_RPC_URL, RpcError } from "./types.ts";
import type { RpcAccountInfo, RpcClient, RpcSignatureInfo, RpcTransaction } from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 50 * 1024 * 1024;

/** Resolve and validate the RPC URL from the environment (SOLANA_DX_RPC_URL). */
export function rpcUrlFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env["SOLANA_DX_RPC_URL"]?.trim();
  const candidate = raw !== undefined && raw !== "" ? raw : DEFAULT_RPC_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("SOLANA_DX_RPC_URL is not a valid URL; expected something like http://127.0.0.1:8899");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`SOLANA_DX_RPC_URL must use http: or https: (got ${parsed.protocol})`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("SOLANA_DX_RPC_URL must not contain credentials (user:password@)");
  }
  return candidate;
}

export interface RpcClientOptions {
  timeoutMs?: number;
  fetch?: typeof fetch;
  maxResponseBytes?: number;
}

/** Safe form of an RPC URL for messages: the origin, plus "/…" when a path or query exists (which may hold API keys). */
export function displayRpcUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "<invalid URL>";
  }
  const hasMore = parsed.pathname !== "/" || parsed.search !== "";
  return `${parsed.origin}${hasMore ? "/…" : ""}`;
}

const MAX_REMOTE_MESSAGE = 300;

function unreachable(url: string): RpcError {
  return new RpcError(
    `Cannot reach the RPC endpoint at ${url} (is solana-test-validator running? start one with \`solana-dx validator\`)`,
  );
}

function isTimeout(err: unknown, timeoutSignal: AbortSignal): boolean {
  if (timeoutSignal.aborted) return true;
  return err instanceof Error && err.name === "TimeoutError";
}

async function readLimited(res: Response, max: number, abort: AbortController): Promise<string> {
  const declared = res.headers.get("content-length");
  if (declared !== null && Number(declared) > max) {
    abort.abort();
    throw new RpcError(`RPC response too large (more than ${max} bytes)`);
  }
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      abort.abort();
      await reader.cancel().catch(() => undefined);
      throw new RpcError(`RPC response too large (more than ${max} bytes)`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function createRpcClient(url: string, options: RpcClientOptions = {}): RpcClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const doFetch = options.fetch ?? fetch;
  const shown = displayRpcUrl(url);
  let nextId = 1;

  async function call<T>(method: string, params: unknown[]): Promise<T> {
    const id = nextId++;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const abort = new AbortController();
    const signal = AbortSignal.any([timeoutSignal, abort.signal]);
    const timeoutError = (): RpcError =>
      new RpcError(`RPC request to ${shown} timed out after ${timeoutMs} ms (method ${method})`);

    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal,
        redirect: "error",
      });
    } catch (err) {
      if (isTimeout(err, timeoutSignal)) throw timeoutError();
      throw unreachable(shown);
    }

    let text: string;
    try {
      if (!res.ok) {
        abort.abort();
        throw new RpcError(`RPC endpoint at ${shown} returned HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`);
      }
      text = await readLimited(res, maxBytes, abort);
    } catch (err) {
      if (err instanceof RpcError) throw err;
      if (isTimeout(err, timeoutSignal)) throw timeoutError();
      throw new RpcError(`Failed to read the RPC response from ${shown}`);
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new RpcError(`RPC endpoint at ${shown} returned invalid JSON (method ${method})`);
    }
    if (!isRecord(body)) {
      throw new RpcError(`RPC endpoint at ${shown} returned an unexpected response (method ${method})`);
    }
    const error = body["error"];
    if (error !== undefined && error !== null) {
      if (isRecord(error)) {
        const message = typeof error["message"] === "string" ? error["message"] : "RPC error";
        const code = typeof error["code"] === "number" ? error["code"] : undefined;
        throw new RpcError(message.length > MAX_REMOTE_MESSAGE ? `${message.slice(0, MAX_REMOTE_MESSAGE)}…` : message, code, error["data"]);
      }
      throw new RpcError("RPC error");
    }
    if (!("result" in body)) {
      throw new RpcError(`RPC endpoint at ${shown} returned no result (method ${method})`);
    }
    return body["result"] as T;
  }

  return { url, call };
}

export function getAccountInfo(
  c: RpcClient,
  address: string,
): Promise<{ slot: number; value: RpcAccountInfo | null }> {
  return c
    .call<{ context: { slot: number }; value: RpcAccountInfo | null }>("getAccountInfo", [
      address,
      { encoding: "base64", commitment: "confirmed" },
    ])
    .then((r) => ({ slot: r.context.slot, value: r.value }));
}

export function getTransaction(c: RpcClient, signature: string): Promise<RpcTransaction | null> {
  return c.call<RpcTransaction | null>("getTransaction", [
    signature,
    { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
  ]);
}

export function getSignaturesForAddress(
  c: RpcClient,
  address: string,
  limit: number,
): Promise<RpcSignatureInfo[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    return Promise.reject(new RangeError("limit must be an integer between 1 and 1000"));
  }
  return c.call<RpcSignatureInfo[]>("getSignaturesForAddress", [address, { limit, commitment: "confirmed" }]);
}

export function getMinimumBalanceForRentExemption(c: RpcClient, dataLen: number): Promise<number> {
  return c.call<number>("getMinimumBalanceForRentExemption", [dataLen]);
}

export async function getHealth(c: RpcClient): Promise<"ok"> {
  const r = await c.call<unknown>("getHealth", []);
  if (r !== "ok") throw new RpcError(`RPC node is unhealthy (getHealth returned ${JSON.stringify(r)})`);
  return "ok";
}

export function getVersion(c: RpcClient): Promise<{ "solana-core": string; "feature-set"?: number }> {
  return c.call<{ "solana-core": string; "feature-set"?: number }>("getVersion", []);
}
