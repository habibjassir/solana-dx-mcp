// IDL-driven Borsh decoder for accounts, instruction data and Anchor events.
// Output follows the frozen JSON-safe contract in decoded-types.ts.
import { formatIdlType } from "./idl.ts";
import type { DecodedAccount, DecodedEvent, DecodedInstruction, DecodedValue } from "./decoded-types.ts";
import type { Idl, IdlDefinedFields, IdlGenericArg, IdlType, IdlTypeDef } from "./idl-types.ts";
import { base58Encode } from "../solana/base58.ts";
import { decodeZeroCopy, zeroCopyLayout } from "./zero-copy.ts";

/** Maximum nesting of compound values (and of type resolution) before decoding is refused. */
export const MAX_DECODE_DEPTH = 64;

/** Output limits: decoding still validates every byte, but only this much is kept in the result. */
export const MAX_SHOWN_ELEMENTS = 1000;
export const MAX_SHOWN_STRING_CHARS = 10_000;
export const MAX_SHOWN_HEX_BYTES = 4096;
/** Total array elements kept across one decode (guards nested vectors). */
export const MAX_KEPT_ELEMENTS = 20_000;
export const MAX_DECODED_ARGS = 100;
/** Cap for human-readable tool text (about 256 KB). */
export const MAX_TEXT_CHARS = 262_144;

/** Cuts text to MAX_TEXT_CHARS and appends a truncation note. */
export function capText(text: string, max: number = MAX_TEXT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: `${text.slice(0, max)}\n... output truncated (${text.length - max} more character(s)) ...\n`, truncated: true };
}

/** Sets an own enumerable property even for keys such as "__proto__". */
export function setOwn(target: Record<string, DecodedValue>, key: string, value: DecodedValue): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Total characters (strings, hex, decimal strings, keys) kept across one decode. */
export const MAX_DECODED_CHARS = 512 * 1024;
export const BUDGET_MARKER = `\u2026 output truncated (budget of ${MAX_DECODED_CHARS} characters reached)`;
export const BUDGET_WARNING = `output truncated: the decoded value reached the budget of ${MAX_DECODED_CHARS} characters; later values were replaced by a marker`;

/** Character budget shared by every decoder call that feeds one result. */
export class CharBudget {
  used = 0;
  exhausted = false;
  readonly max: number;

  constructor(max: number = MAX_DECODED_CHARS) {
    this.max = max;
  }

  /** Spends n characters; false (and exhausted) when they do not fit. */
  take(n: number): boolean {
    if (this.exhausted) return false;
    if (this.used + n > this.max) {
      this.exhausted = true;
      return false;
    }
    this.used += n;
    return true;
  }
}

/** The warning (at most one) describing how a decode was cut. */
export function truncationWarnings(truncated: boolean, budget: CharBudget): string[] {
  if (budget.exhausted) return [BUDGET_WARNING];
  return truncated ? [TRUNCATED_WARNING] : [];
}

export const TRUNCATED_WARNING = "some values were cut to keep the output small (see the \u2026 markers)";

/** Raised when bytes do not match the IDL layout. The message names the field path and byte offset. */
export class BorshDecodeError extends Error {
  path: string;
  offset: number;

  constructor(reason: string, path: string, offset: number) {
    super(`${reason} at ${path || "(root)"} (byte offset ${offset})`);
    this.name = "BorshDecodeError";
    this.path = path;
    this.offset = offset;
  }
}

const FIXED_SIZES: Record<string, number> = {
  bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4,
  u64: 8, i64: 8, f64: 8, u128: 16, i128: 16, u256: 32, i256: 32, pubkey: 32,
};

const WIDE_INTS: Record<string, { bytes: number; signed: boolean }> = {
  u64: { bytes: 8, signed: false }, i64: { bytes: 8, signed: true },
  u128: { bytes: 16, signed: false }, i128: { bytes: 16, signed: true },
  u256: { bytes: 32, signed: false }, i256: { bytes: 32, signed: true },
};

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

type GenericEnv = { types: Map<string, IdlType>; consts: Map<string, number> };

const EMPTY_ENV: GenericEnv = { types: new Map(), consts: new Map() };

const utf8 = new TextDecoder("utf-8", { fatal: true });

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += HEX[b];
  return out;
}

/** Hex of at most MAX_SHOWN_HEX_BYTES bytes, with a marker when cut. */
function shownHex(bytes: Uint8Array): string {
  if (bytes.length <= MAX_SHOWN_HEX_BYTES) return toHex(bytes);
  return `${toHex(bytes.subarray(0, MAX_SHOWN_HEX_BYTES))}\u2026 ${bytes.length - MAX_SHOWN_HEX_BYTES} more byte(s)`;
}

function join(base: string, part: string): string {
  return base === "" ? part : `${base}.${part}`;
}

function isField(f: unknown): f is { name: string; type: IdlType } {
  return typeof f === "object" && f !== null && "name" in f && "type" in f && typeof f.name === "string";
}

function isU8(type: IdlType): boolean {
  return type === "u8";
}

class Decoder {
  private readonly types: Map<string, IdlTypeDef>;
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  offset: number;
  private depth = 0;
  private kept = 0;
  /** True once any value was cut by an output limit. */
  truncated = false;
  readonly budget: CharBudget;

  constructor(idl: Idl, bytes: Uint8Array, offset: number, budget: CharBudget = new CharBudget()) {
    this.budget = budget;
    this.types = new Map((idl.types ?? []).map((t) => [t.name, t]));
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  fail(reason: string, path: string, at: number = this.offset): never {
    throw new BorshDecodeError(reason, path, at);
  }

  typeDef(name: string, path: string): IdlTypeDef {
    const def = this.types.get(name);
    if (!def) this.fail(`Unknown type "${name}"`, path);
    return def;
  }

  private need(n: number, what: string, path: string): void {
    if (n > this.remaining) {
      this.fail(`Unexpected end of data: ${what} needs ${n} byte(s) but only ${this.remaining} remain`, path);
    }
  }

  private take(n: number, what: string, path: string): Uint8Array {
    this.need(n, what, path);
    const out = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  private enter(path: string): void {
    if (this.depth >= MAX_DECODE_DEPTH) this.fail(`Maximum nesting depth ${MAX_DECODE_DEPTH} exceeded`, path);
    this.depth++;
  }

  /** Replaces generic parameters with their concrete arguments from env. */
  private substitute(type: IdlType, env: GenericEnv): IdlType {
    if (typeof type === "string") return type;
    if ("generic" in type) return env.types.get(type.generic) ?? type;
    if ("option" in type) return { option: this.substitute(type.option, env) };
    if ("coption" in type) return { coption: this.substitute(type.coption, env) };
    if ("vec" in type) return { vec: this.substitute(type.vec, env) };
    if ("array" in type) {
      const [inner, len] = type.array;
      const n = typeof len === "number" ? len : (env.consts.get(len.generic) ?? len);
      return { array: [this.substitute(inner, env), n] };
    }
    const g = type.defined.generics;
    if (!g) return type;
    return {
      defined: {
        name: type.defined.name,
        generics: g.map((a): IdlGenericArg => {
          if (a.kind === "type") return { kind: "type", type: this.substitute(a.type, env) };
          const c = env.consts.get(a.value);
          return c === undefined ? a : { kind: "const", value: String(c) };
        }),
      },
    };
  }

  private arrayLength(len: number | { generic: string }, env: GenericEnv, path: string): number {
    if (typeof len === "number") return len;
    const c = env.consts.get(len.generic);
    if (c === undefined) this.fail(`Unresolved const generic "${len.generic}"`, path);
    return c;
  }

  /** Builds the generic environment for an instantiation of a defined type. */
  private bind(def: IdlTypeDef, args: IdlGenericArg[], env: GenericEnv, path: string): GenericEnv {
    const params = def.generics ?? [];
    if (params.length !== args.length) {
      this.fail(`Type "${def.name}" expects ${params.length} generic argument(s) but got ${args.length}`, path);
    }
    const inner: GenericEnv = { types: new Map(), consts: new Map() };
    params.forEach((p, i) => {
      const a = args[i];
      if (p.kind === "type") {
        if (a?.kind !== "type") this.fail(`Generic "${p.name}" of "${def.name}" expects a type`, path);
        inner.types.set(p.name, this.substitute(a.type, env));
      } else {
        if (a?.kind !== "const") this.fail(`Generic "${p.name}" of "${def.name}" expects a const value`, path);
        const raw = env.consts.get(a.value) ?? Number(a.value);
        if (!Number.isSafeInteger(raw) || raw < 0) this.fail(`Invalid const generic value "${a.value}" for "${p.name}"`, path);
        inner.consts.set(p.name, raw);
      }
    });
    return inner;
  }

  /** Smallest number of bytes a value of this type can occupy (used to reject impossible counts early). */
  minSize(type: IdlType, env: GenericEnv, path: string, level = 0, visiting: Set<string> = new Set()): number {
    if (level > MAX_DECODE_DEPTH) this.fail(`Maximum nesting depth ${MAX_DECODE_DEPTH} exceeded`, path);
    if (typeof type === "string") {
      if (type === "string" || type === "bytes") return 4;
      return FIXED_SIZES[type] ?? this.fail(`Unsupported type "${type}"`, path);
    }
    if ("option" in type) return 1;
    if ("coption" in type) return 4;
    if ("vec" in type) return 4;
    if ("array" in type) {
      const n = this.arrayLength(type.array[1], env, path);
      const m = this.minSize(type.array[0], env, path, level + 1, visiting);
      return n * m;
    }
    if ("generic" in type) {
      const t = env.types.get(type.generic);
      if (!t) this.fail(`Unresolved generic type "${type.generic}"`, path);
      return this.minSize(t, EMPTY_ENV, path, level + 1, visiting);
    }
    const name = type.defined.name;
    const def = this.typeDef(name, path);
    // A recursive reference can only be reached through a non-recursive alternative of the enclosing
    // type, so it contributes at least one byte (an enum tag).
    if (visiting.has(name)) return 1;
    const inner = this.bind(def, type.defined.generics ?? [], env, path);
    const ty = def.type;
    const fieldsMin = (fields: IdlDefinedFields | undefined): number => {
      let total = 0;
      for (const f of fields ?? []) total += this.minSize(isField(f) ? f.type : (f as IdlType), inner, path, level + 1, visiting);
      return total;
    };
    visiting.add(name);
    try {
      if (ty.kind === "struct") return fieldsMin(ty.fields);
      if (ty.kind === "enum") {
        if (ty.variants.length === 0) return 1;
        return 1 + Math.min(...ty.variants.map((v) => fieldsMin(v.fields)));
      }
      return this.minSize(ty.alias, inner, path, level + 1, visiting);
    } finally {
      visiting.delete(name);
    }
  }

  /** Collects decoded elements; only the first ones are kept, the rest are decoded (validated) and counted. */
  private collect(len: number, decodeAt: (i: number) => DecodedValue): DecodedValue[] {
    const out: DecodedValue[] = [];
    let omitted = 0;
    for (let i = 0; i < len; i++) {
      const spent = this.budget.exhausted;
      const value = decodeAt(i);
      if (!spent && out.length < MAX_SHOWN_ELEMENTS && this.kept < MAX_KEPT_ELEMENTS) {
        out.push(value);
        this.kept++;
      } else {
        omitted++;
      }
    }
    if (omitted > 0) {
      this.truncated = true;
      out.push(`\u2026 ${omitted} more element(s)`);
    }
    return out;
  }

  decode(type: IdlType, path: string, env: GenericEnv): DecodedValue {
    if (typeof type === "string") return this.primitive(type, path);
    if ("generic" in type) {
      const t = env.types.get(type.generic);
      if (!t) this.fail(`Unresolved generic type "${type.generic}"`, path);
      return this.decode(t, path, EMPTY_ENV);
    }
    this.enter(path);
    try {
      if ("option" in type) {
        const start = this.offset;
        const tag = this.take(1, "Option tag", path)[0];
        if (tag === 0) return null;
        if (tag !== 1) this.fail(`Invalid Option tag ${tag}`, path, start);
        return this.decode(type.option, path, env);
      }
      if ("coption" in type) {
        const start = this.offset;
        this.need(4, "COption tag", path);
        const tag = this.view.getUint32(this.offset, true);
        this.offset += 4;
        if (tag === 0) return null;
        if (tag !== 1) this.fail(`Invalid COption tag ${tag}`, path, start);
        return this.decode(type.coption, path, env);
      }
      if ("vec" in type) {
        const start = this.offset;
        this.need(4, "Vec length", path);
        const len = this.view.getUint32(this.offset, true);
        this.offset += 4;
        const inner = this.substitute(type.vec, env);
        if (isU8(inner)) {
          if (len > this.remaining) this.fail(`Vec<u8> length ${len} exceeds the ${this.remaining} remaining byte(s)`, path, start);
          return this.hex(this.take(len, "Vec<u8>", path));
        }
        const min = Math.max(1, this.minSize(inner, EMPTY_ENV, path));
        if (len * min > this.remaining) {
          this.fail(`Vec length ${len} cannot fit in the ${this.remaining} remaining byte(s)`, path, start);
        }
        return this.collect(len, (i) => this.decode(inner, `${path}[${i}]`, EMPTY_ENV));
      }
      if ("array" in type) {
        const [rawInner, rawLen] = type.array;
        const len = this.arrayLength(rawLen, env, path);
        const inner = this.substitute(rawInner, env);
        if (isU8(inner)) return this.hex(this.take(len, `[u8; ${len}]`, path));
        const min = this.minSize(inner, EMPTY_ENV, path);
        if (len * min > this.remaining || (min === 0 && len > this.remaining)) {
          this.fail(`Array of ${len} element(s) cannot fit in the ${this.remaining} remaining byte(s)`, path);
        }
        return this.collect(len, (i) => this.decode(inner, `${path}[${i}]`, EMPTY_ENV));
      }
      return this.defined(type.defined.name, type.defined.generics ?? [], path, env);
    } finally {
      this.depth--;
    }
  }

  defined(name: string, args: IdlGenericArg[], path: string, env: GenericEnv): DecodedValue {
    const def = this.typeDef(name, path);
    const inner = this.bind(def, args, env, path);
    const ty = def.type;
    if (ty.kind === "struct") return this.fields(ty.fields, path, inner);
    if (ty.kind === "enum") {
      const start = this.offset;
      const index = this.take(1, "enum variant index", path)[0] ?? 0;
      const variant = ty.variants[index];
      if (!variant) this.fail(`Invalid variant index ${index} for enum "${name}" (${ty.variants.length} variant(s))`, path, start);
      if (!variant.fields || variant.fields.length === 0) return this.text(variant.name);
      const wrapped: Record<string, DecodedValue> = {};
      this.spend(variant.name.length);
      setOwn(wrapped, variant.name, this.fields(variant.fields, join(path, variant.name), inner));
      return wrapped;
    }
    return this.decode(ty.alias, path, inner);
  }

  /** Spends n characters of the budget; flags the cut when it is exhausted. */
  private spend(n: number): boolean {
    if (this.budget.take(n)) return true;
    this.truncated = true;
    return false;
  }

  private text(s: string): string {
    return this.spend(s.length) ? s : BUDGET_MARKER;
  }

  private hex(bytes: Uint8Array): string {
    if (bytes.length > MAX_SHOWN_HEX_BYTES) this.truncated = true;
    if (!this.spend(Math.min(bytes.length, MAX_SHOWN_HEX_BYTES) * 2)) return BUDGET_MARKER;
    return shownHex(bytes);
  }

  private fields(fields: IdlDefinedFields | undefined, path: string, env: GenericEnv): DecodedValue {
    const list = fields ?? [];
    if (list.length > 0 && list.every(isField)) {
      const out: { [key: string]: DecodedValue } = {};
      for (const f of list as { name: string; type: IdlType }[]) {
        this.spend(f.name.length);
        setOwn(out, f.name, this.decode(f.type, join(path, f.name), env));
      }
      return out;
    }
    if (list.length === 0) return {};
    return list.map((f, i) => this.decode(isField(f) ? f.type : (f as IdlType), join(path, String(i)), env));
  }

  private primitive(type: string, path: string): DecodedValue {
    const start = this.offset;
    switch (type) {
      case "bool": {
        const b = this.take(1, "bool", path)[0];
        if (b === 0) return false;
        if (b === 1) return true;
        return this.fail(`Invalid bool value ${b}`, path, start);
      }
      case "u8": return this.take(1, "u8", path)[0] ?? 0;
      case "i8": this.need(1, "i8", path); this.offset += 1; return this.view.getInt8(start);
      case "u16": this.need(2, "u16", path); this.offset += 2; return this.view.getUint16(start, true);
      case "i16": this.need(2, "i16", path); this.offset += 2; return this.view.getInt16(start, true);
      case "u32": this.need(4, "u32", path); this.offset += 4; return this.view.getUint32(start, true);
      case "i32": this.need(4, "i32", path); this.offset += 4; return this.view.getInt32(start, true);
      case "f32": this.need(4, "f32", path); this.offset += 4; return finite(this.view.getFloat32(start, true));
      case "f64": this.need(8, "f64", path); this.offset += 8; return finite(this.view.getFloat64(start, true));
      case "pubkey": {
        const key = this.take(32, "pubkey", path);
        return this.spend(44) ? base58Encode(key) : BUDGET_MARKER;
      }
      case "string":
      case "bytes": {
        this.need(4, `${type} length`, path);
        const len = this.view.getUint32(start, true);
        this.offset += 4;
        if (len > this.remaining) {
          this.fail(`${type === "string" ? "String" : "Bytes"} length ${len} exceeds the ${this.remaining} remaining byte(s)`, path, start);
        }
        const raw = this.take(len, type, path);
        if (type === "bytes") return this.hex(raw);
        try {
          const text = utf8.decode(raw);
          if (text.length > MAX_SHOWN_STRING_CHARS) {
            this.truncated = true;
            return this.text(`${text.slice(0, MAX_SHOWN_STRING_CHARS)}\u2026 ${text.length - MAX_SHOWN_STRING_CHARS} more character(s)`);
          }
          return this.text(text);
        } catch {
          return this.fail("Invalid UTF-8 in string", path, start);
        }
      }
      default: {
        const wide = WIDE_INTS[type];
        if (!wide) return this.fail(`Unsupported type "${type}"`, path);
        const raw = this.take(wide.bytes, type, path);
        let v = 0n;
        for (let i = raw.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(raw[i] ?? 0);
        if (wide.signed && (raw[raw.length - 1] ?? 0) & 0x80) v -= 1n << BigInt(wide.bytes * 8);
        return this.text(v.toString());
      }
    }
  }
}

/** Floats are numbers; NaN and infinities (not representable in JSON) become strings. */
function finite(n: number): DecodedValue {
  return Number.isFinite(n) ? n : String(n);
}

function startsWith(data: Uint8Array, prefix: number[]): boolean {
  if (prefix.length === 0 || prefix.length > data.length) return false;
  return prefix.every((b, i) => data[i] === b);
}

/** Longest non-empty discriminator that prefixes data. */
function matchDiscriminator<T extends { discriminator: number[] }>(items: T[] | undefined, data: Uint8Array): T | null {
  let best: T | null = null;
  for (const item of items ?? []) {
    if (startsWith(data, item.discriminator) && (!best || item.discriminator.length > best.discriminator.length)) best = item;
  }
  return best;
}

/** Decodes one value of the given IDL type starting at offset; returns the value and the offset after it. */
export function decodeType(idl: Idl, type: IdlType, bytes: Uint8Array, offset = 0, budget?: CharBudget): { value: DecodedValue; offset: number } {
  if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length) {
    throw new BorshDecodeError(`Offset ${offset} is outside the ${bytes.length}-byte buffer`, formatIdlType(type), offset);
  }
  const d = new Decoder(idl, bytes, offset, budget);
  const value = d.decode(type, formatIdlType(type), EMPTY_ENV);
  return { value, offset: d.offset };
}

/** Identifies an account by discriminator and decodes it. Returns null when no account discriminator matches. */
export function decodeAccountData(idl: Idl, data: Uint8Array, budget: CharBudget = new CharBudget()): DecodedAccount | null {
  const account = matchDiscriminator(idl.accounts, data);
  if (!account) return null;
  const start = account.discriminator.length;
  const d = new Decoder(idl, data, start, budget);
  const def = (idl.types ?? []).find((t) => t.name === account.name);
  if (!def) {
    return { account: account.name, value: null, extraBytes: 0, warnings: [`no type definition for account "${account.name}"`] };
  }
  const ser = def.serialization;
  if (ser === "bytemuck" || ser === "bytemuckunsafe") {
    const size = zeroCopyLayout(idl, account.name).size;
    const { value, warnings } = decodeZeroCopy(idl, account.name, data.subarray(start), budget);
    return { account: account.name, value, extraBytes: Math.max(0, data.length - start - size), warnings };
  }
  if (typeof ser === "object") {
    return { account: account.name, value: null, extraBytes: 0, warnings: [`custom serialization "${ser.custom}" is not decoded`] };
  }
  const value = d.defined(account.name, [], account.name, EMPTY_ENV);
  const warnings = truncationWarnings(d.truncated, budget);
  return { account: account.name, value, extraBytes: data.length - d.offset, warnings };
}

/** Identifies an instruction by discriminator and decodes its arguments in order. Null when none matches. */
export function decodeInstructionData(idl: Idl, data: Uint8Array, budget?: CharBudget): DecodedInstruction | null {
  const ix = matchDiscriminator(idl.instructions, data);
  if (!ix) return null;
  const d = new Decoder(idl, data, ix.discriminator.length, budget);
  const args: Record<string, DecodedValue> = {};
  const warnings: string[] = [];
  let shown = 0;
  for (const arg of ix.args) {
    const value = d.decode(arg.type, join(ix.name, arg.name), EMPTY_ENV);
    if (shown < MAX_DECODED_ARGS) setOwn(args, arg.name, value);
    shown++;
  }
  if (shown > MAX_DECODED_ARGS) warnings.push(`${shown - MAX_DECODED_ARGS} more argument(s) not shown`);
  const extra = data.length - d.offset;
  if (extra > 0) warnings.push(`${extra} trailing byte(s) after instruction arguments`);
  warnings.push(...truncationWarnings(d.truncated, d.budget));
  return { instruction: ix.name, args, warnings };
}

/** Identifies an Anchor event by discriminator and decodes the type of the same name. Null when none matches. */
export function decodeEventData(idl: Idl, data: Uint8Array, budget?: CharBudget): DecodedEvent | null {
  const event = matchDiscriminator(idl.events, data);
  if (!event) return null;
  const d = new Decoder(idl, data, event.discriminator.length, budget);
  const value = d.defined(event.name, [], event.name, EMPTY_ENV);
  return { event: event.name, value };
}
