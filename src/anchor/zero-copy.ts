// Layout and decoding of zero-copy (bytemuck, C layout) accounts.
// Output follows the JSON-safe contract in decoded-types.ts.
import { formatIdlType } from "./idl.ts";
import { BUDGET_MARKER, CharBudget, MAX_KEPT_ELEMENTS, MAX_SHOWN_ELEMENTS, MAX_SHOWN_HEX_BYTES, setOwn, truncationWarnings } from "./borsh.ts";
import type { DecodedValue } from "./decoded-types.ts";
import type { Idl, IdlType, IdlTypeDef } from "./idl-types.ts";
import { base58Encode } from "../solana/base58.ts";

export interface ZeroCopyField {
  path: string;
  offset: number;
  size: number;
  type: string;
}

export interface ZeroCopyLayout {
  size: number;
  align: number;
  packed: boolean;
  fields: ZeroCopyField[];
  padding: number;
  warnings: string[];
}

/**
 * Alignment of each primitive on the SBF target. Exported so it can be corrected against real validator data.
 *
 * u128/i128 use 8: the SBF target spec in Solana's rustc fork (platform-tools, `sbf_solana_solana` /
 * `sbf_base`) uses the data layout "e-m:e-p:64:64-i64:64-n32:64-S128", which has no "i128:128" entry, so
 * LLVM falls back to the largest smaller integer alignment (i64:64, 8 bytes). The 16-byte i128 alignment
 * that rustc 1.77 / LLVM 18 introduced was a change to the x86 data layouts, not to SBF. Host-side
 * (x86_64) layouts of the same struct can therefore differ from on-chain ones.
 */
export const SBF_ALIGN: Readonly<Record<string, number>> = Object.freeze({
  bool: 1, u8: 1, i8: 1,
  u16: 2, i16: 2,
  u32: 4, i32: 4, f32: 4,
  u64: 8, i64: 8, f64: 8,
  u128: 8, i128: 8,
  pubkey: 1,
});

const SIZES: Record<string, number> = {
  bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4,
  u64: 8, i64: 8, f64: 8, u128: 16, i128: 16, pubkey: 32,
};

const MAX_DEPTH = 64;
const MAX_LAYOUT_FIELDS = 1000;
/** Solana account data limit; no valid layout is larger. */
const MAX_LAYOUT_SIZE = 10 * 1024 * 1024;

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

/** Resolved layout of one type: size, alignment and bytes that carry data (the rest is padding). */
interface TypeLayout {
  size: number;
  align: number;
  data: number;
}

interface StructLayout extends TypeLayout {
  packed: boolean;
  /** Field name (or tuple index), type and offset within the struct. */
  members: { name: string; type: IdlType; offset: number; layout: TypeLayout }[];
  tuple: boolean;
}

function join(base: string, part: string): string {
  return base === "" ? part : `${base}.${part}`;
}

function roundUp(n: number, align: number): number {
  return Math.ceil(n / align) * align;
}

function isField(f: unknown): f is { name: string; type: IdlType } {
  return typeof f === "object" && f !== null && "name" in f && "type" in f && typeof f.name === "string";
}

class Layouts {
  private readonly types: Map<string, IdlTypeDef>;
  private readonly structs = new Map<string, StructLayout>();
  private readonly stack: string[] = [];
  readonly warnings: string[] = [];

  constructor(idl: Idl) {
    this.types = new Map((idl.types ?? []).map((t) => [t.name, t]));
  }

  private warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  typeDef(name: string, path: string): IdlTypeDef {
    const def = this.types.get(name);
    if (!def) {
      const names = [...this.types.keys()];
      throw new Error(`Unknown type "${name}"${path ? ` at ${path}` : ""}. Available types: ${names.length > 0 ? names.join(", ") : "(none)"}`);
    }
    return def;
  }

  private invalid(path: string, type: IdlType, why: string): never {
    throw new Error(`Field ${path || "(root)"} has type ${formatIdlType(type)}, which is not valid in a zero-copy account: ${why}`);
  }

  of(type: IdlType, path: string): TypeLayout {
    if (typeof type === "string") {
      const size = SIZES[type];
      const align = SBF_ALIGN[type];
      if (size === undefined || align === undefined) {
        this.invalid(path, type, type === "string" || type === "bytes" ? "it has a variable length" : "it has no fixed C layout");
      }
      return { size, align, data: size };
    }
    if ("option" in type || "coption" in type) this.invalid(path, type, "Option has no C layout (use a flag field)");
    if ("vec" in type) this.invalid(path, type, "it has a variable length");
    if ("generic" in type) this.invalid(path, type, "generic types are not supported");
    if ("array" in type) {
      const [inner, len] = type.array;
      if (typeof len !== "number") this.invalid(path, type, "const generic array lengths are not supported");
      if (!Number.isSafeInteger(len) || len < 0) this.invalid(path, type, `invalid array length ${len}`);
      const el = this.of(inner, `${path}[]`);
      const size = el.size * len;
      if (!Number.isSafeInteger(size) || size > MAX_LAYOUT_SIZE) {
        this.invalid(path, type, `its size exceeds the ${MAX_LAYOUT_SIZE}-byte account data limit`);
      }
      return { size, align: el.align, data: el.data * len };
    }
    if (type.defined.generics && type.defined.generics.length > 0) this.invalid(path, type, "generic types are not supported");
    return this.defined(type.defined.name, path);
  }

  defined(name: string, path: string): TypeLayout {
    const def = this.typeDef(name, path);
    if (def.type.kind === "type") {
      if (this.stack.includes(name) || this.stack.length >= MAX_DEPTH) {
        throw new Error(`Recursive type "${name}" at ${path || name}: ${[...this.stack, name].join(" -> ")}`);
      }
      this.stack.push(name);
      try {
        return this.of(def.type.alias, path);
      } finally {
        this.stack.pop();
      }
    }
    return this.struct(name, path);
  }

  struct(name: string, path: string): StructLayout {
    const cached = this.structs.get(name);
    if (cached) return cached;
    const def = this.typeDef(name, path);
    const at = path || name;
    if (def.type.kind === "enum") {
      throw new Error(`Field ${at} has type ${name}, which is not valid in a zero-copy account: enums have no fixed C layout`);
    }
    if (def.type.kind !== "struct") throw new Error(`Type "${name}" at ${at} is not a struct`);
    if ((def.generics ?? []).length > 0) throw new Error(`Type "${name}" at ${at} is generic, which zero-copy layout does not support`);
    if (this.stack.includes(name) || this.stack.length >= MAX_DEPTH) {
      throw new Error(`Recursive type "${name}" at ${at}: ${[...this.stack, name].join(" -> ")}`);
    }

    const repr = def.repr;
    if (!repr) this.warn(`type "${name}" has no repr in the IDL; assuming repr(C)`);
    else if (repr.kind === "rust") this.warn(`type "${name}" uses repr(Rust), whose layout is not stable; assuming repr(C)`);
    const packed = repr?.packed === true;
    if (packed && repr?.align !== undefined) this.warn(`type "${name}" is both packed and aligned; using packed`);

    this.stack.push(name);
    try {
      const list = def.type.fields ?? [];
      const tuple = list.length > 0 && !list.every(isField);
      const members: StructLayout["members"] = [];
      let offset = 0;
      let align = 1;
      let data = 0;
      list.forEach((f, i) => {
        const fieldName = isField(f) ? f.name : String(i);
        const type = isField(f) ? f.type : (f as IdlType);
        const layout = this.of(type, join(path, fieldName));
        if (!packed) {
          offset = roundUp(offset, layout.align);
          align = Math.max(align, layout.align);
        }
        members.push({ name: fieldName, type, offset, layout });
        offset += layout.size;
        data += layout.data;
      });
      if (packed) align = 1;
      else if (repr?.align !== undefined && repr.align > align) align = repr.align;
      const out: StructLayout = { size: roundUp(offset, align), align, data, packed, members, tuple };
      this.structs.set(name, out);
      return out;
    } finally {
      this.stack.pop();
    }
  }

  /** Flattens field offsets: nested structs are expanded, arrays are listed as one entry. */
  flatten(layout: StructLayout, base: number, path: string, out: ZeroCopyField[]): void {
    for (const m of layout.members) {
      if (out.length >= MAX_LAYOUT_FIELDS) {
        this.warn(`field list cut at ${MAX_LAYOUT_FIELDS} entries`);
        return;
      }
      const p = join(path, m.name);
      out.push({ path: p, offset: base + m.offset, size: m.layout.size, type: formatIdlType(m.type) });
      const nested = this.structOf(m.type);
      if (nested) this.flatten(nested, base + m.offset, p, out);
    }
  }

  /** Struct layout behind a field type (following aliases), or null for primitives and arrays. */
  structOf(type: IdlType, depth = 0): StructLayout | null {
    if (typeof type === "string" || !("defined" in type)) return null;
    const def = this.types.get(type.defined.name);
    if (!def) return null;
    if (def.type.kind === "type") {
      if (depth >= MAX_DEPTH) throw new Error(`Recursive type "${def.name}": alias chain too deep`);
      return this.structOf(def.type.alias, depth + 1);
    }
    if (def.type.kind !== "struct") return null;
    return this.structs.get(def.name) ?? null;
  }
}

/** C layout of a zero-copy struct on the SBF target. Throws for types that are not valid in zero-copy. */
export function zeroCopyLayout(idl: Idl, typeName: string): ZeroCopyLayout {
  const layouts = new Layouts(idl);
  const root = layouts.struct(typeName, "");
  const fields: ZeroCopyField[] = [];
  layouts.flatten(root, 0, "", fields);
  return {
    size: root.size,
    align: root.align,
    packed: root.packed,
    fields,
    padding: root.size - root.data,
    warnings: layouts.warnings,
  };
}

class ZeroCopyReader {
  private readonly view: DataView;
  private kept = 0;
  truncated = false;
  /** Paths of values that could not be read because the data is too short. */
  readonly missing: string[] = [];
  readonly invalid: string[] = [];

  private readonly layouts: Layouts;
  private readonly data: Uint8Array;

  private readonly budget: CharBudget;

  constructor(layouts: Layouts, data: Uint8Array, budget: CharBudget) {
    this.budget = budget;
    this.layouts = layouts;
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private spend(n: number): boolean {
    if (this.budget.take(n)) return true;
    this.truncated = true;
    return false;
  }

  private fits(offset: number, size: number, path: string): boolean {
    if (offset + size <= this.data.length) return true;
    this.missing.push(path);
    return false;
  }

  read(type: IdlType, offset: number, path: string, depth = 0): DecodedValue {
    if (typeof type === "string") return this.primitive(type, offset, path);
    if ("array" in type) {
      const [inner, len] = type.array;
      const n = typeof len === "number" ? len : 0;
      if (inner === "u8") {
        if (!this.fits(offset, n, path)) return null;
        const bytes = this.data.subarray(offset, offset + n);
        if (n > MAX_SHOWN_HEX_BYTES) this.truncated = true;
        if (!this.spend(Math.min(n, MAX_SHOWN_HEX_BYTES) * 2)) return BUDGET_MARKER;
        if (n <= MAX_SHOWN_HEX_BYTES) return hex(bytes);
        return `${hex(bytes.subarray(0, MAX_SHOWN_HEX_BYTES))}… ${n - MAX_SHOWN_HEX_BYTES} more byte(s)`;
      }
      const el = this.layouts.of(inner, `${path}[]`);
      const out: DecodedValue[] = [];
      const count = Math.max(0, Math.min(n, MAX_SHOWN_ELEMENTS, MAX_KEPT_ELEMENTS - this.kept));
      const omitted = n - count;
      let shown = 0;
      for (let i = 0; i < count && !this.budget.exhausted; i++) {
        out.push(this.read(inner, offset + i * el.size, `${path}[${i}]`, depth));
        this.kept++;
        shown++;
      }
      if (omitted > 0 || shown < count) {
        this.truncated = true;
        out.push(`… ${omitted + count - shown} more element(s)`);
      }
      return out;
    }
    if (!("defined" in type)) return null;
    const def = this.layouts.typeDef(type.defined.name, path);
    if (def.type.kind === "type") {
      if (depth >= MAX_DEPTH) throw new Error(`Recursive type "${def.name}" at ${path || def.name}: alias chain too deep`);
      return this.read(def.type.alias, offset, path, depth + 1);
    }
    return this.struct(this.layouts.struct(def.name, path), offset, path);
  }

  struct(layout: StructLayout, offset: number, path: string): DecodedValue {
    if (layout.tuple) return layout.members.map((m) => this.read(m.type, offset + m.offset, join(path, m.name)));
    const out: { [key: string]: DecodedValue } = {};
    for (const m of layout.members) {
      this.spend(m.name.length);
      setOwn(out, m.name, this.read(m.type, offset + m.offset, join(path, m.name)));
    }
    return out;
  }

  private num(s: string): string {
    return this.spend(s.length) ? s : BUDGET_MARKER;
  }

  private primitive(type: string, at: number, path: string): DecodedValue {
    const size = SIZES[type] ?? 0;
    if (!this.fits(at, size, path)) return null;
    const v = this.view;
    switch (type) {
      case "bool": {
        const b = v.getUint8(at);
        if (b > 1) {
          this.invalid.push(`${path} (byte ${b})`);
          return null;
        }
        return b === 1;
      }
      case "u8": return v.getUint8(at);
      case "i8": return v.getInt8(at);
      case "u16": return v.getUint16(at, true);
      case "i16": return v.getInt16(at, true);
      case "u32": return v.getUint32(at, true);
      case "i32": return v.getInt32(at, true);
      case "f32": return finite(v.getFloat32(at, true));
      case "f64": return finite(v.getFloat64(at, true));
      case "u64": return this.num(v.getBigUint64(at, true).toString());
      case "i64": return this.num(v.getBigInt64(at, true).toString());
      case "u128":
      case "i128": {
        const lo = v.getBigUint64(at, true);
        const hi = type === "i128" ? v.getBigInt64(at + 8, true) : v.getBigUint64(at + 8, true);
        return this.num(((hi << 64n) | lo).toString());
      }
      case "pubkey": return this.spend(44) ? base58Encode(this.data.subarray(at, at + 32)) : BUDGET_MARKER;
      default: return null;
    }
  }
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += HEX[b];
  return out;
}

/** Floats are numbers; NaN and infinities (not representable in JSON) become strings. */
function finite(n: number): DecodedValue {
  return Number.isFinite(n) ? n : String(n);
}

function listPaths(paths: string[]): string {
  const shown = paths.slice(0, 10).join(", ");
  return paths.length > 10 ? `${shown} and ${paths.length - 10} more` : shown;
}

/** Decodes a zero-copy struct. data excludes the 8-byte discriminator; padding bytes are ignored. */
export function decodeZeroCopy(idl: Idl, typeName: string, data: Uint8Array, budget: CharBudget = new CharBudget()): { value: DecodedValue; warnings: string[] } {
  const layouts = new Layouts(idl);
  const root = layouts.struct(typeName, "");
  const reader = new ZeroCopyReader(layouts, data, budget);
  const value = reader.struct(root, 0, "");
  const warnings = [...layouts.warnings];
  if (reader.missing.length > 0) {
    warnings.push(
      `data is ${data.length} byte(s) but ${typeName} needs ${root.size}; ${reader.missing.length} value(s) not read (null): ${listPaths(reader.missing)}`,
    );
  }
  if (reader.invalid.length > 0) warnings.push(`invalid bool value(s) shown as null: ${listPaths(reader.invalid)}`);
  warnings.push(...truncationWarnings(reader.truncated, budget));
  return { value, warnings };
}
