import { test } from "node:test";
import assert from "node:assert/strict";
import { ok } from "../src/mcp/types.ts";
import { sha256 } from "@noble/hashes/sha2.js";

test("toolchain runs TypeScript tests and resolves @noble", () => {
  assert.equal(ok("x").content[0]?.text, "x");
  assert.equal(sha256(new Uint8Array()).length, 32);
});
