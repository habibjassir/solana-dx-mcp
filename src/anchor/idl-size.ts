// Account space estimation from an IDL using Borsh sizes (C layout for zero-copy accounts).
import { formatIdlType } from "./idl.ts";
import { zeroCopyLayout } from "./zero-copy.ts";
import type { Idl, IdlDefinedFields, IdlType, IdlTypeDef } from "./idl-types.ts";

export interface SpaceReport {
  account: string;
  discriminator: number;
  fixed: number;
  total: number | null;
  dynamicFields: { path: string; type: string }[];
  warnings: string[];
}

const PRIMITIVE_SIZES: Record<string, number> = {
  bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4,
  u64: 8, i64: 8, f64: 8, u128: 16, i128: 16, u256: 32, i256: 32, pubkey: 32,
};

type GenericEnv = { types: Map<string, IdlType>; consts: Map<string, number> };

const EMPTY_ENV: GenericEnv = { types: new Map(), consts: new Map() };

function listNames(names: string[]): string {
  return names.length > 0 ? names.join(", ") : "(none)";
}

function join(base: string, part: string): string {
  return base === "" ? part : `${base}.${part}`;
}

class Sizer {
  readonly dynamicFields: { path: string; type: string }[] = [];
  private readonly types: Map<string, IdlTypeDef>;
  private readonly stack: string[] = [];

  constructor(idl: Idl) {
    this.types = new Map((idl.types ?? []).map((t) => [t.name, t]));
  }

  typeDef(name: string, at: string): IdlTypeDef {
    const def = this.types.get(name);
    if (!def) {
      throw new Error(`Unknown type "${name}"${at ? ` at ${at}` : ""}. Available types: ${listNames([...this.types.keys()])}`);
    }
    return def;
  }

  /** Replaces generic parameters with their concrete arguments (for display). */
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
        generics: g.map((a) => (a.kind === "type" ? { kind: "type" as const, type: this.substitute(a.type, env) } : a)),
      },
    };
  }

  private dynamic(path: string, type: IdlType, env: GenericEnv): void {
    this.dynamicFields.push({ path, type: formatIdlType(this.substitute(type, env)) });
  }

  size(type: IdlType, path: string, env: GenericEnv): number {
    if (typeof type === "string") {
      if (type === "string" || type === "bytes") {
        this.dynamic(path, type, env);
        return 4;
      }
      const s = PRIMITIVE_SIZES[type];
      if (s === undefined) throw new Error(`Unsupported type "${type}" at ${path}`);
      return s;
    }
    if ("option" in type) return 1 + this.size(type.option, path, env);
    if ("coption" in type) return 4 + this.size(type.coption, path, env);
    if ("vec" in type) {
      this.dynamic(path, type, env);
      return 4;
    }
    if ("array" in type) {
      const [inner, len] = type.array;
      let n: number;
      if (typeof len === "number") n = len;
      else {
        const c = env.consts.get(len.generic);
        if (c === undefined) throw new Error(`Unresolved const generic "${len.generic}" at ${path}`);
        n = c;
      }
      return n * this.size(inner, `${path}[]`, env);
    }
    if ("generic" in type) {
      const t = env.types.get(type.generic);
      if (!t) throw new Error(`Unresolved generic type "${type.generic}" at ${path}`);
      return this.size(t, path, EMPTY_ENV);
    }
    return this.sizeDefined(type.defined.name, type.defined.generics ?? [], path, env);
  }

  sizeDefined(
    name: string,
    args: NonNullable<Extract<IdlType, { defined: unknown }>["defined"]["generics"]>,
    path: string,
    env: GenericEnv,
  ): number {
    const def = this.typeDef(name, path);
    // Key by instantiation so Wrapper<Wrapper<u8>> is not mistaken for recursion.
    const key = formatIdlType(this.substitute({ defined: { name, generics: args } }, env));
    if (this.stack.includes(key) || this.stack.length >= 64) {
      throw new Error(`Recursive type "${name}" at ${path || name}: ${[...this.stack, key].join(" -> ")}`);
    }
    const params = def.generics ?? [];
    if (params.length !== args.length) {
      throw new Error(`Type "${name}" expects ${params.length} generic argument(s) but got ${args.length}${path ? ` at ${path}` : ""}`);
    }
    const inner: GenericEnv = { types: new Map(), consts: new Map() };
    params.forEach((p, i) => {
      const a = args[i];
      if (p.kind === "type") {
        if (a?.kind !== "type") throw new Error(`Generic "${p.name}" of "${name}" expects a type${path ? ` at ${path}` : ""}`);
        inner.types.set(p.name, this.substitute(a.type, env));
      } else {
        if (a?.kind !== "const") throw new Error(`Generic "${p.name}" of "${name}" expects a const value${path ? ` at ${path}` : ""}`);
        const raw = env.consts.get(a.value) ?? Number(a.value);
        if (!Number.isInteger(raw) || raw < 0) throw new Error(`Invalid const generic value "${a.value}" for "${p.name}"`);
        inner.consts.set(p.name, raw);
      }
    });

    this.stack.push(key);
    try {
      const ty = def.type;
      if (ty.kind === "struct") return this.sizeFields(ty.fields, path, inner);
      if (ty.kind === "enum") {
        let max = 0;
        for (const v of ty.variants) max = Math.max(max, this.sizeFields(v.fields, join(path, v.name), inner));
        return 1 + max;
      }
      return this.size(ty.alias, path, inner);
    } finally {
      this.stack.pop();
    }
  }

  private sizeFields(fields: IdlDefinedFields | undefined, path: string, env: GenericEnv): number {
    if (!fields) return 0;
    let total = 0;
    fields.forEach((f, i) => {
      if (typeof f === "object" && "name" in f && "type" in f && typeof f.name === "string") {
        total += this.size(f.type, join(path, f.name), env);
      } else {
        total += this.size(f as IdlType, join(path, String(i)), env);
      }
    });
    return total;
  }
}

export function accountSpace(idl: Idl, accountName: string): SpaceReport {
  const accounts = idl.accounts ?? [];
  const account = accounts.find((a) => a.name === accountName);
  if (!account) {
    throw new Error(`Unknown account "${accountName}". Available accounts: ${listNames(accounts.map((a) => a.name))}`);
  }
  const sizer = new Sizer(idl);
  const def = sizer.typeDef(account.name, "");
  const warnings: string[] = [];
  const ser = def.serialization;
  if (ser === "bytemuck" || ser === "bytemuckunsafe") {
    const layout = zeroCopyLayout(idl, account.name);
    const discriminator = account.discriminator.length;
    const fixed = discriminator + layout.size;
    return { account: account.name, discriminator, fixed, total: fixed, dynamicFields: [], warnings: layout.warnings };
  }
  let unsupportedLayout = false;
  if (typeof ser === "object") {
    unsupportedLayout = true;
    warnings.push(`custom serialization "${ser.custom}" not supported; fixed is a Borsh estimate`);
  }

  const body = sizer.sizeDefined(account.name, [], "", EMPTY_ENV);
  const discriminator = account.discriminator.length;
  const fixed = discriminator + body;
  const dynamicFields = sizer.dynamicFields;
  return {
    account: account.name,
    discriminator,
    fixed,
    total: dynamicFields.length === 0 && !unsupportedLayout ? fixed : null,
    dynamicFields,
    warnings,
  };
}
