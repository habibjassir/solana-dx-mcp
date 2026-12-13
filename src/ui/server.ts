// Local web UI server: static files from ui/ plus a small JSON API over the tool registry.
// Security model (docs/design.md): 127.0.0.1 only, Host and Origin checks, token header, strict CSP,
// static files from a fixed map built at startup (URL paths are never joined to filesystem paths).
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isInside } from "../anchor/workspace.ts";
import type { AnyToolDefinition, ToolContext } from "../mcp/types.ts";
import {
  MAX_BODY_BYTES,
  SECURITY_HEADERS,
  STATIC_PATH_RE,
  apiError,
  buildStatus,
  isAllowedHost,
  isAllowedOrigin,
  isJsonContentType,
  matchApiRoute,
  parseJsonObject,
  runToolCall,
  staticContentType,
  tokenMatches,
  toolSummaries,
} from "./api.ts";
import type { ApiReply } from "./api.ts";
import { UI_TOKEN_HEADER } from "./types.ts";
import type { UiServerOptions } from "./types.ts";

export interface UiServerConfig extends UiServerOptions {
  ctx: ToolContext;
  tools: AnyToolDefinition[];
  /** Folder with the UI assets; defaults to the package's ui/ folder (works from src/ui and dist/ui). */
  uiDir?: string;
}

export interface UiServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

interface StaticFile {
  body: Buffer;
  contentType: string;
}

const HOST = "127.0.0.1";
const MAX_WALK_DEPTH = 8;

function defaultUiDir(): string {
  return fileURLToPath(new URL("../../ui/", import.meta.url));
}

function log(msg: string): void {
  process.stderr.write(msg.endsWith("\n") ? msg : `${msg}\n`);
}

/**
 * Walks `uiDir` once and loads every allowed file into memory, keyed by URL path ("/css/app.css").
 * Symlinks, files with other extensions, unusual names and anything whose real path leaves `uiDir` are skipped.
 * A missing folder yields an empty map.
 */
export async function buildStaticMap(uiDir: string): Promise<Map<string, StaticFile>> {
  const files = new Map<string, StaticFile>();
  let realRoot: string;
  try {
    realRoot = await realpath(uiDir);
  } catch {
    return files;
  }

  async function walk(dir: string, urlPrefix: string, depth: number): Promise<void> {
    if (depth > MAX_WALK_DEPTH) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const urlPath = `${urlPrefix}/${entry.name}`;
      if (!STATIC_PATH_RE.test(urlPath)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, urlPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const contentType = staticContentType(entry.name);
      if (contentType === undefined) continue;
      try {
        // Defense in depth against junctions or links not reported as symlinks.
        if (!isInside(realRoot, await realpath(full))) continue;
        files.set(urlPath, { body: await readFile(full), contentType });
      } catch {
        // Unreadable file: not served.
      }
    }
  }

  await walk(realRoot, "", 0);
  return files;
}

function applySecurityHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  res.setHeader("Cache-Control", "no-store");
}

function sendJson(res: ServerResponse, reply: ApiReply, extraHeaders: Record<string, string> = {}): void {
  const body = Buffer.from(JSON.stringify(reply.body), "utf8");
  res.writeHead(reply.status, {
    ...extraHeaders,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
  });
  res.end(body);
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value.join(", ") : value;
}

type BodyResult = { ok: true; text: string } | { ok: false; reply: ApiReply };

/** Reads the request body up to MAX_BODY_BYTES; larger bodies become 413 without being buffered. */
function readBody(req: IncomingMessage): Promise<BodyResult> {
  const tooLarge: BodyResult = { ok: false, reply: apiError(413, "payload_too_large", `The request body is larger than ${MAX_BODY_BYTES} bytes.`) };
  const declared = headerValue(req, "content-length");
  if (declared !== undefined && Number(declared) > MAX_BODY_BYTES) return Promise.resolve(tooLarge);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: BodyResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        chunks.length = 0;
        finish(tooLarge);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish({ ok: true, text: Buffer.concat(chunks, total).toString("utf8") }));
    req.on("error", () => finish({ ok: false, reply: apiError(400, "bad_request", "The request body could not be read.") }));
  });
}

export async function startUiServer(config: UiServerConfig): Promise<UiServer> {
  const { ctx, token } = config;
  const workspace = config.workspace;
  const registry = new Map<string, AnyToolDefinition>(config.tools.map((t) => [t.name, t]));
  const staticFiles = await buildStaticMap(config.uiDir ?? defaultUiDir());
  let port = config.port;

  async function handleApi(req: IncomingMessage, res: ServerResponse, method: string, pathname: string): Promise<void> {
    if (!tokenMatches(headerValue(req, UI_TOKEN_HEADER), token)) {
      sendJson(res, apiError(401, "unauthorized", "Missing or invalid token."));
      return;
    }
    const route = matchApiRoute(method, pathname);
    switch (route.kind) {
      case "notFound":
        sendJson(res, apiError(404, "not_found", "Not found."));
        return;
      case "methodNotAllowed":
        sendJson(res, apiError(405, "bad_request", "Method not allowed."), { Allow: route.allow });
        return;
      case "listTools":
        sendJson(res, { status: 200, body: { ok: true, result: toolSummaries([...registry.values()]) } });
        return;
      case "status":
        sendJson(res, { status: 200, body: { ok: true, result: await buildStatus(ctx, workspace) } });
        return;
      case "callTool": {
        if (!isAllowedOrigin(headerValue(req, "origin"), port)) {
          sendJson(res, apiError(403, "forbidden", "Cross-origin requests are not allowed."));
          return;
        }
        if (!isJsonContentType(headerValue(req, "content-type"))) {
          sendJson(res, apiError(415, "bad_request", "The request body must be application/json."));
          return;
        }
        const tool = registry.get(route.name);
        if (tool === undefined) {
          sendJson(res, apiError(404, "not_found", "Unknown tool."));
          return;
        }
        const body = await readBody(req);
        if (!body.ok) {
          // Do not keep reading an oversized upload; close the connection after replying.
          sendJson(res, body.reply, { Connection: "close" });
          return;
        }
        const parsed = parseJsonObject(body.text);
        if (!parsed.ok) {
          sendJson(res, parsed.reply);
          return;
        }
        sendJson(res, await runToolCall(tool, parsed.value, ctx, workspace, log));
        return;
      }
    }
  }

  function handleStatic(res: ServerResponse, method: string, pathname: string): void {
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed\n");
      return;
    }
    const file = staticFiles.get(pathname === "/" ? "/index.html" : pathname);
    if (file === undefined) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(method === "HEAD" ? undefined : "Not found\n");
      return;
    }
    res.writeHead(200, { "Content-Type": file.contentType, "Content-Length": String(file.body.length) });
    res.end(method === "HEAD" ? undefined : file.body);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applySecurityHeaders(res);
    if (!isAllowedHost(req.headers.host, port)) {
      res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      res.end("Misdirected request\n");
      return;
    }
    const method = req.method ?? "GET";
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", `http://${HOST}:${port}`).pathname;
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request\n");
      return;
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      await handleApi(req, res, method, pathname);
    } else {
      handleStatic(res, method, pathname);
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      log(err instanceof Error && err.stack !== undefined ? err.stack : String(err));
      if (!res.headersSent) sendJson(res, apiError(500, "internal", "Internal error."));
      else res.destroy();
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once("error", onError);
    server.listen(config.port, HOST, () => {
      server.off("error", onError);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://${HOST}:${port}/?token=${token}`,
    port,
    close(): Promise<void> {
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
