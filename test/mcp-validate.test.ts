import { test } from "node:test";
import assert from "node:assert/strict";
import { validateInput } from "../src/mcp/validate.ts";
import type { JsonSchema } from "../src/mcp/types.ts";

test("type: each primitive type accepts and rejects", () => {
  assert.deepEqual(validateInput({ type: "string" }, "a"), []);
  assert.deepEqual(validateInput({ type: "string" }, 1), ["input: must be a string"]);
  assert.deepEqual(validateInput({ type: "integer" }, 3), []);
  assert.deepEqual(validateInput({ type: "integer" }, 3.5), ["input: must be an integer"]);
  assert.deepEqual(validateInput({ type: "number" }, 3.5), []);
  assert.deepEqual(validateInput({ type: "number" }, "3"), ["input: must be a number"]);
  assert.deepEqual(validateInput({ type: "boolean" }, false), []);
  assert.deepEqual(validateInput({ type: "boolean" }, 0), ["input: must be a boolean"]);
  assert.deepEqual(validateInput({ type: "array" }, []), []);
  assert.deepEqual(validateInput({ type: "array" }, {}), ["input: must be an array"]);
  assert.deepEqual(validateInput({ type: "object" }, {}), []);
  assert.deepEqual(validateInput({ type: "object" }, null), ["input: must be an object"]);
  assert.deepEqual(validateInput({ type: "object" }, []), ["input: must be an object"]);
});

test("properties and required use property paths", () => {
  const schema: JsonSchema = {
    type: "object",
    properties: { program: { type: "string" }, count: { type: "integer" } },
    required: ["program"],
  };
  assert.deepEqual(validateInput(schema, { program: "x" }), []);
  assert.deepEqual(validateInput(schema, {}), ["program: is required"]);
  assert.deepEqual(validateInput(schema, { program: "x", count: "2" }), ["count: must be an integer"]);
});

test("additionalProperties: allowed by default, false rejects, schema validates", () => {
  const base: JsonSchema = { type: "object", properties: { a: { type: "string" } } };
  assert.deepEqual(validateInput(base, { a: "x", b: 1 }), []);
  assert.deepEqual(validateInput({ ...base, additionalProperties: false }, { a: "x", b: 1 }), ["b: is not allowed"]);
  assert.deepEqual(validateInput({ ...base, additionalProperties: { type: "number" } }, { b: 1 }), []);
  assert.deepEqual(validateInput({ ...base, additionalProperties: { type: "number" } }, { b: "1" }), [
    "b: must be a number",
  ]);
});

test("items with nested paths and enum message", () => {
  const schema: JsonSchema = {
    type: "object",
    properties: {
      seeds: {
        type: "array",
        items: { type: "object", properties: { type: { type: "string", enum: ["string", "pubkey"] } } },
      },
    },
  };
  assert.deepEqual(validateInput(schema, { seeds: [{ type: "string" }, { type: "u8" }] }), [
    "seeds[1].type: must be one of string, pubkey",
  ]);
  assert.deepEqual(validateInput({ type: "array", items: { type: "integer" } }, [1, "x"]), [
    "input[1]: must be an integer",
  ]);
});

test("enum with numbers", () => {
  assert.deepEqual(validateInput({ enum: [1, 2] }, 2), []);
  assert.deepEqual(validateInput({ enum: [1, 2] }, 3), ["input: must be one of 1, 2"]);
});

test("minimum and maximum", () => {
  const s: JsonSchema = { type: "integer", minimum: 0, maximum: 255 };
  assert.deepEqual(validateInput(s, 0), []);
  assert.deepEqual(validateInput(s, 255), []);
  assert.deepEqual(validateInput(s, -1), ["input: must be >= 0"]);
  assert.deepEqual(validateInput(s, 256), ["input: must be <= 255"]);
});

test("minLength and maxLength count code points", () => {
  const s: JsonSchema = { type: "string", minLength: 2, maxLength: 3 };
  assert.deepEqual(validateInput(s, "ab"), []);
  assert.deepEqual(validateInput(s, "a"), ["input: must have at least 2 characters"]);
  assert.deepEqual(validateInput(s, "abcd"), ["input: must have at most 3 characters"]);
  assert.deepEqual(validateInput(s, "\u{1F600}\u{1F600}"), []);
});

test("minItems and maxItems", () => {
  const s: JsonSchema = { type: "array", minItems: 1, maxItems: 2 };
  assert.deepEqual(validateInput(s, [1]), []);
  assert.deepEqual(validateInput(s, []), ["input: must have at least 1 items"]);
  assert.deepEqual(validateInput(s, [1, 2, 3]), ["input: must have at most 2 items"]);
});

test("pattern uses the unicode flag", () => {
  const s: JsonSchema = { type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]+$" };
  assert.deepEqual(validateInput(s, "abc"), []);
  assert.deepEqual(validateInput(s, "0OIl"), ["input: must match pattern ^[1-9A-HJ-NP-Za-km-z]+$"]);
  assert.deepEqual(validateInput({ type: "string", pattern: "^\\p{L}+$" }, "ñandú"), []);
  assert.deepEqual(validateInput({ type: "string", pattern: "(" }, "x"), ["input: schema pattern is invalid"]);
});

test("explicit path prefix and multiple errors", () => {
  assert.deepEqual(validateInput({ type: "string" }, 1, "seed"), ["seed: must be a string"]);
  const schema: JsonSchema = {
    type: "object",
    properties: { a: { type: "string" }, b: { type: "integer" } },
    required: ["a", "b"],
  };
  assert.deepEqual(validateInput(schema, {}), ["a: is required", "b: is required"]);
});
