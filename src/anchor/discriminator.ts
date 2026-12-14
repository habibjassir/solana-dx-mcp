// Anchor discriminators: first 8 bytes of sha256("<namespace>:<name>").
import { sha256 } from "@noble/hashes/sha2.js";

function discriminator(preimage: string): number[] {
  return Array.from(sha256(new TextEncoder().encode(preimage)).slice(0, 8));
}

export function accountDiscriminator(name: string): number[] {
  return discriminator(`account:${name}`);
}

export function eventDiscriminator(name: string): number[] {
  return discriminator(`event:${name}`);
}

export function instructionDiscriminator(name: string): number[] {
  return discriminator(`global:${toSnakeCase(name)}`);
}

/**
 * Converts camelCase / PascalCase to snake_case, close to Rust's `heck` crate used by Anchor:
 * "initializeVault" -> "initialize_vault", "HTTPServer" -> "http_server", snake input unchanged.
 */
export function toSnakeCase(name: string): string {
  return name
    .replace(/[\s-]+/g, "_")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}
