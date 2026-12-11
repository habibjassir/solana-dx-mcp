// Minimal JSON Schema validator for the subset declared in types.ts.
import type { JsonSchema } from "./types.ts";

const patternCache = new Map<string, RegExp | null>();

function compilePattern(pattern: string): RegExp | null {
  let re = patternCache.get(pattern);
  if (re === undefined) {
    try {
      re = new RegExp(pattern, "u");
    } catch {
      re = null;
    }
    patternCache.set(pattern, re);
  }
  return re;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function label(path: string): string {
  return path === "" ? "input" : path;
}

function child(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

const TYPE_NAMES: Record<NonNullable<JsonSchema["type"]>, string> = {
  object: "an object",
  string: "a string",
  integer: "an integer",
  number: "a number",
  boolean: "a boolean",
  array: "an array",
};

function matchesType(type: NonNullable<JsonSchema["type"]>, value: unknown): boolean {
  switch (type) {
    case "object":
      return isPlainObject(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
  }
}

/** Validates `value` against `schema`; returns human-readable errors, [] when valid. */
export function validateInput(schema: JsonSchema, value: unknown, path = ""): string[] {
  const at = label(path);

  if (schema.type !== undefined && !matchesType(schema.type, value)) {
    return [`${at}: must be ${TYPE_NAMES[schema.type]}`];
  }

  const errors: string[] = [];

  if (schema.enum !== undefined && !schema.enum.some((option) => option === value)) {
    errors.push(`${at}: must be one of ${schema.enum.join(", ")}`);
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${at}: must be >= ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${at}: must be <= ${schema.maximum}`);
    }
  }

  if (typeof value === "string") {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) {
      errors.push(`${at}: must have at least ${schema.minLength} characters`);
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      errors.push(`${at}: must have at most ${schema.maxLength} characters`);
    }
    if (schema.pattern !== undefined) {
      const re = compilePattern(schema.pattern);
      if (re === null) {
        errors.push(`${at}: schema pattern is invalid`);
      } else if (!re.test(value)) {
        errors.push(`${at}: must match pattern ${schema.pattern}`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${at}: must have at least ${schema.minItems} items`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push(`${at}: must have at most ${schema.maxItems} items`);
    }
    if (schema.items !== undefined) {
      const items = schema.items;
      value.forEach((item: unknown, i) => {
        errors.push(...validateInput(items, item, `${at}[${i}]`));
      });
    }
  }

  if (isPlainObject(value)) {
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key) || value[key] === undefined) {
        errors.push(`${child(path, key)}: is required`);
      }
    }
    for (const [key, propValue] of Object.entries(value)) {
      if (propValue === undefined) continue;
      const propSchema = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (propSchema !== undefined) {
        errors.push(...validateInput(propSchema, propValue, child(path, key)));
      } else if (schema.additionalProperties === false) {
        errors.push(`${child(path, key)}: is not allowed`);
      } else if (isPlainObject(schema.additionalProperties)) {
        errors.push(...validateInput(schema.additionalProperties, propValue, child(path, key)));
      }
    }
  }

  return errors;
}
