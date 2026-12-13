// @ts-check
// Same-origin client for the local UI server. No imports from src/.

const TOKEN_KEY = "solana-dx-token";
const TOKEN_HEADER = "x-solana-dx-token";
const SESSION_EXPIRED = "Your session expired. Open the new address printed by solana-dx ui.";

/**
 * @typedef {{ name: string, title: string, description: string, inputSchema: any }} ToolSummary
 * @typedef {{ version: string, locale?: string, workspace: { root: string, programs: string[] } | null, rpc: { url: string, healthy: boolean, solanaCore?: string } }} StatusResponse
 * @typedef {{ content: { type: "text", text: string }[], structuredContent?: Record<string, unknown>, isError?: boolean }} ToolResult
 */

export class ApiError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "ApiError";
    /** @type {string} */
    this.code = code;
  }
}

/** Reads ?token= from the URL, keeps it in sessionStorage and strips it from the address bar. */
export function initAuth() {
  const url = new URL(globalThis.location.href);
  const fromUrl = url.searchParams.get("token");
  if (fromUrl) {
    globalThis.sessionStorage.setItem(TOKEN_KEY, fromUrl);
    url.searchParams.delete("token");
    globalThis.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  return Boolean(globalThis.sessionStorage.getItem(TOKEN_KEY));
}

/**
 * @param {string} path
 * @param {RequestInit} [init]
 * @returns {Promise<any>}
 */
async function request(path, init = {}) {
  const headers = new Headers(init.headers);
  headers.set(TOKEN_HEADER, globalThis.sessionStorage.getItem(TOKEN_KEY) ?? "");
  let res;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError("network", "Could not reach the local server.");
  }
  /** @type {any} */
  let body;
  try {
    body = await res.json();
  } catch {
    if (res.status === 401) throw new ApiError("unauthorized", SESSION_EXPIRED);
    throw new ApiError("parse", "The server sent an unreadable response.");
  }
  if (res.status === 401) throw new ApiError("unauthorized", SESSION_EXPIRED);
  if (!body || typeof body !== "object" || body.ok !== true) {
    const e = body && body.error ? body.error : {};
    throw new ApiError(String(e.code ?? "internal"), String(e.message ?? "Unexpected response"));
  }
  return body.result;
}

/** @returns {Promise<ToolSummary[]>} */
export function listTools() {
  return request("/api/tools");
}

/** @returns {Promise<StatusResponse>} */
export function getStatus() {
  return request("/api/status");
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @returns {Promise<ToolResult>}
 */
export function callTool(name, input) {
  return request(`/api/tools/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
}
