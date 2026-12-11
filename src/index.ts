#!/usr/bin/env node
// MCP server entry point (stdio).
import { createServer } from "./mcp/server.ts";
import { serveStdio } from "./mcp/stdio.ts";
import { allTools } from "./tools/index.ts";
import { NAME, VERSION } from "./version.ts";

const server = createServer({ name: NAME, version: VERSION }, allTools, { cwd: process.cwd(), env: process.env });
await serveStdio(server);
