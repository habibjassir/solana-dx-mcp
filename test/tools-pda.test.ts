import { test } from "node:test";
import { createServer } from "node:http";
import type { Server } from "node:http";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { derivePdaTool, parsePairs, parseSeedArg, pdaFromIdlTool, pdaTools } from "../src/tools/pda.ts";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import { validateInput } from "../src/mcp/validate.ts";
import { base58Encode } from "../src/solana/base58.ts";
import { findProgramAddress } from "../src/solana/pda.ts";
import { parsePubkey } from "../src/solana/pubkey.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "workspace-basic");
const ctx: ToolContext = { cwd: FIXTURE, env: {} };
const COUNTER_ID = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";
const LEGACY_ID = "BPFLoaderUpgradeab1e11111111111111111111111";
const AUTHORITY = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const OTHER = "ATokenGPvbdGVxr1b2hvZbsiqW4xWqLzKqHaMjkcfBH";

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const u64 = (n: bigint): Uint8Array => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const expected = (seeds: Uint8Array[], program: string) => {
  const r = findProgramAddress(seeds, parsePubkey(program));
  return { address: base58Encode(r.address), bump: r.bump };
};
const sc = (r: ToolResult): Record<string, unknown> => {
  assert.ok(r.structuredContent);
  assert.deepEqual(JSON.parse(JSON.stringify(r.structuredContent)), r.structuredContent);
  return r.structuredContent;
};

interface Vector {
  programId: string;
  seedsHex: string[];
  address: string;
  bump: number;
}
const vectors = (JSON.parse(readFileSync(path.join(import.meta.dirname, "vectors", "pda.json"), "utf8")) as { pda: Vector[] }).pda;

test("pdaTools exports both tools with object schemas", () => {
  assert.deepEqual(pdaTools.map((t) => t.name), ["pda_derive", "pda_from_idl"]);
  for (const t of pdaTools) {
    assert.equal(t.inputSchema.additionalProperties, false);
    for (const [name, prop] of Object.entries(t.inputSchema.properties)) assert.ok(prop.description, `${t.name}.${name} has a description`);
  }
});

test("pda_derive matches kit vectors (bytes_hex seeds)", async () => {
  const picks = vectors.filter((v) => v.seedsHex.length <= 15 && v.seedsHex.every((h) => h.length <= 64));
  assert.ok(picks.length >= 10);
  const sample = [...picks.slice(0, 12), ...picks.filter((_, i) => i % 7 === 0).slice(0, 20)];
  for (const v of sample) {
    const input = { programId: v.programId, seeds: v.seedsHex.map((h) => ({ type: "bytes_hex" as const, value: h })) };
    assert.deepEqual(validateInput(derivePdaTool.inputSchema, input), []);
    const s = sc(await derivePdaTool.handler(input, ctx));
    assert.equal(s["address"], v.address);
    assert.equal(s["bump"], v.bump);
    assert.equal(s["programId"], v.programId);
  }
});

test("pda_derive encodes typed seeds and prints a readable answer", async () => {
  const r = await derivePdaTool.handler(
    { programId: COUNTER_ID, seeds: [{ type: "string", value: "counter" }, { type: "pubkey", value: AUTHORITY }, { type: "u64", value: "7" }] },
    ctx,
  );
  const exp = expected([utf8("counter"), parsePubkey(AUTHORITY), u64(7n)], COUNTER_ID);
  const s = sc(r);
  assert.equal(s["address"], exp.address);
  assert.equal(s["bump"], exp.bump);
  assert.deepEqual((s["seeds"] as { hex: string }[]).map((x) => x.hex), ["636f756e746572", Buffer.from(parsePubkey(AUTHORITY)).toString("hex"), "0700000000000000"]);
  const text = r.content[0]?.text ?? "";
  assert.ok(text.startsWith(`${exp.address}\nbump ${exp.bump}\n`));
  assert.match(text, /string "counter" -> 636f756e746572/);
});

test("pda_derive resolves a workspace program name", async () => {
  const s = sc(await derivePdaTool.handler({ programId: "counter", seeds: [{ type: "string", value: "config" }] }, ctx));
  assert.equal(s["programId"], COUNTER_ID);
  assert.equal(s["address"], expected([utf8("config")], COUNTER_ID).address);
  await assert.rejects(derivePdaTool.handler({ programId: "nope", seeds: [] }, ctx), (e: unknown) => {
    assert.ok(e instanceof ToolInputError);
    assert.match(e.message, /neither a program address nor a workspace program/);
    assert.match(e.message, /Available: counter, legacy_vault/);
    return true;
  });
});

test("pda_derive enforces seed limits", async () => {
  const sixteen = Array.from({ length: 16 }, () => ({ type: "u8" as const, value: "1" }));
  assert.notDeepEqual(validateInput(derivePdaTool.inputSchema, { programId: COUNTER_ID, seeds: sixteen }), []);
  await assert.rejects(derivePdaTool.handler({ programId: COUNTER_ID, seeds: sixteen }, ctx), ToolInputError);
  const fifteen = sixteen.slice(1);
  assert.equal(typeof sc(await derivePdaTool.handler({ programId: COUNTER_ID, seeds: fifteen }, ctx))["bump"], "number");
  await assert.rejects(
    derivePdaTool.handler({ programId: COUNTER_ID, seeds: [{ type: "string", value: "x".repeat(33) }] }, ctx),
    /at most 32 bytes/,
  );
  await assert.rejects(derivePdaTool.handler({ programId: COUNTER_ID, seeds: [{ type: "u8", value: "256" }] }, ctx), /Seed 1 \(u8\)/);
});

test("pda derive coerce: type:value split on the first colon, aliases, errors", () => {
  const coerce = derivePdaTool.cli.coerce?.["seeds"];
  assert.ok(coerce);
  assert.deepEqual(coerce(["str:a:b", "hex:00ff", "b58:3yZe7d", "U64:5", "string:"]), [
    { type: "string", value: "a:b" },
    { type: "bytes_hex", value: "00ff" },
    { type: "bytes_base58", value: "3yZe7d" },
    { type: "u64", value: "5" },
    { type: "string", value: "" },
  ]);
  assert.throws(() => parseSeedArg("vault"), (e: unknown) => e instanceof ToolInputError && /--seeds string:vault/.test(e.message));
  assert.throws(() => parseSeedArg("float:1"), /Unknown seed type "float"/);
  assert.throws(() => parseSeedArg(":x"), ToolInputError);
});

test("pda idl coerce: name=value pairs", () => {
  const args = pdaFromIdlTool.cli.coerce?.["args"];
  const accounts = pdaFromIdlTool.cli.coerce?.["accounts"];
  assert.ok(args && accounts);
  assert.deepEqual(args(["vault_id=7", "params.x=a=b"]), { vault_id: "7", "params.x": "a=b" });
  assert.deepEqual(accounts([`authority= ${AUTHORITY}`]), { authority: AUTHORITY });
  assert.throws(() => parsePairs(["=1"], "args", "value"), /--args name=value/);
  assert.throws(() => accounts(["authority"]), ToolInputError);
});

test("pda_from_idl: const + account seed (initialize.counter)", async () => {
  const r = await pdaFromIdlTool.handler(
    { program: "counter", instruction: "initialize", account: "counter", accounts: { authority: AUTHORITY } },
    ctx,
  );
  const s = sc(r);
  const exp = expected([utf8("counter"), parsePubkey(AUTHORITY)], COUNTER_ID);
  assert.equal(s["address"], exp.address);
  assert.equal(s["bump"], exp.bump);
  assert.equal(s["program"], COUNTER_ID);
  assert.equal(s["instruction"], "initialize");
  assert.equal(s["account"], "counter");
  assert.deepEqual((s["seeds"] as { kind: string }[]).map((x) => x.kind), ["const", "account"]);
  assert.match(r.content[0]?.text ?? "", /const "counter" -> 636f756e746572/);
});

test("pda_from_idl: camelCase instruction name and increment.counter", async () => {
  const s = sc(await pdaFromIdlTool.handler({ program: "counter", instruction: "Increment", account: "counter", accounts: { authority: OTHER } }, ctx));
  assert.equal(s["address"], expected([utf8("counter"), parsePubkey(OTHER)], COUNTER_ID).address);
});

test("pda_from_idl: const + arg + account in a composite (deposit_to_vault.vault_accounts.vault)", async () => {
  const s = sc(
    await pdaFromIdlTool.handler(
      { program: "counter", instruction: "depositToVault", account: "vault", args: { vaultId: "42" }, accounts: { authority: AUTHORITY } },
      ctx,
    ),
  );
  const exp = expected([utf8("vault"), u64(42n), parsePubkey(AUTHORITY)], COUNTER_ID);
  assert.equal(s["address"], exp.address);
  assert.equal(s["account"], "vault_accounts.vault");
});

test("pda_from_idl: PDA program from an account seed (config)", async () => {
  const s = sc(
    await pdaFromIdlTool.handler(
      { program: "counter", instruction: "deposit_to_vault", account: "vault_accounts.config", accounts: { config_program: OTHER } },
      ctx,
    ),
  );
  assert.equal(s["program"], OTHER);
  assert.equal(s["address"], expected([utf8("config")], OTHER).address);
});

test("pda_from_idl: lists every missing input with MCP and CLI forms", async () => {
  await assert.rejects(
    pdaFromIdlTool.handler({ program: "counter", instruction: "deposit_to_vault", account: "vault" }, ctx),
    (e: unknown) => {
      assert.ok(e instanceof ToolInputError);
      assert.match(e.message, /arg "vault_id" \(u64\): pass args: \{ "vault_id": "<value>" \} \(MCP\) or --args vault_id=<value> \(CLI\)/);
      assert.match(e.message, /account "authority": pass accounts: .* or --accounts authority=<pubkey> \(CLI\)/);
      return true;
    },
  );
  await assert.rejects(
    pdaFromIdlTool.handler({ program: "counter", instruction: "deposit_to_vault", account: "config" }, ctx),
    /account "config_program"/,
  );
  await assert.rejects(
    pdaFromIdlTool.handler({ program: "counter", instruction: "initialize", account: "authority" }, ctx),
    /has no PDA seeds.*PDA accounts: counter/,
  );
  await assert.rejects(pdaFromIdlTool.handler({ program: "counter", instruction: "nope", account: "x" }, ctx), /Instructions: deposit_to_vault/);
  await assert.rejects(
    pdaFromIdlTool.handler({ program: "counter", instruction: "deposit_to_vault", account: "vault", args: { vault_id: "-1" }, accounts: { authority: AUTHORITY } }, ctx),
    /Invalid value for arg "vault_id" \(u64\)/,
  );
  await assert.rejects(
    pdaFromIdlTool.handler({ program: "counter", instruction: "initialize", account: "counter", accounts: { authority: "bad" } }, ctx),
    /Invalid pubkey for account "authority"/,
  );
});

test("pda_from_idl: legacy IDL (arg path vault_id vs arg vaultId, const legacy seeds, programId)", async () => {
  const s = sc(
    await pdaFromIdlTool.handler(
      { program: "legacy_vault", instruction: "initialize_vault", account: "vault", args: { vault_id: "3" }, accounts: { owner: AUTHORITY } },
      ctx,
    ),
  );
  assert.equal(s["program"], LEGACY_ID);
  assert.equal(s["address"], expected([utf8("vault"), parsePubkey(AUTHORITY), u64(3n)], LEGACY_ID).address);

  const w = sc(await pdaFromIdlTool.handler({ program: "legacy_vault", instruction: "withdraw", account: "vault" }, ctx));
  const exp = expected([utf8("vault"), Uint8Array.of(1, 2), parsePubkey("11111111111111111111111111111111")], LEGACY_ID);
  assert.equal(w["address"], exp.address);
  assert.equal(w["bump"], exp.bump);
});

// Recursive PDA, dotted struct args, cycles and on-chain fields use a temporary workspace copy.

function withWorkspace(idl: unknown): { ctx: ToolContext; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "pda-tool-"));
  cpSync(path.join(FIXTURE, "Anchor.toml"), path.join(dir, "Anchor.toml"));
  mkdirSync(path.join(dir, "target", "idl"), { recursive: true });
  writeFileSync(path.join(dir, "target", "idl", "counter.json"), JSON.stringify(idl));
  return { ctx: { cwd: dir, env: {} }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const c = (s: string): number[] => Array.from(utf8(s));
const syntheticIdl = {
  address: COUNTER_ID,
  metadata: { name: "counter", version: "0.1.0", spec: "0.1.0" },
  instructions: [
    {
      name: "nested",
      discriminator: [1, 2, 3, 4, 5, 6, 7, 8],
      accounts: [
        { name: "authority", signer: true },
        { name: "counter", pda: { seeds: [{ kind: "const", value: c("counter") }, { kind: "account", path: "authority" }] } },
        {
          name: "receipt",
          pda: {
            seeds: [
              { kind: "const", value: c("receipt") },
              { kind: "account", path: "counter" },
              { kind: "arg", path: "params.id" },
              { kind: "arg", path: "params.tag" },
              { kind: "arg", path: "params.wrapped.value" },
            ],
          },
        },
        { name: "a", pda: { seeds: [{ kind: "account", path: "b" }] } },
        { name: "b", pda: { seeds: [{ kind: "account", path: "a" }] } },
        { name: "owned", pda: { seeds: [{ kind: "account", path: "counter.authority", account: "Counter" }] } },
      ],
      args: [{ name: "params", type: { defined: { name: "Params" } } }],
    },
  ],
  types: [
    {
      name: "Params",
      type: {
        kind: "struct",
        fields: [
          { name: "id", type: "u32" },
          { name: "tag", type: { array: ["u8", 2] } },
          { name: "wrapped", type: { defined: { name: "Wrap", generics: [{ kind: "type", type: "bool" }] } } },
        ],
      },
    },
    { name: "Wrap", generics: [{ kind: "type", name: "T" }], type: { kind: "struct", fields: [{ name: "value", type: { generic: "T" } }] } },
  ],
};

test("pda_from_idl: recursive PDA seed and dotted struct args", async () => {
  const ws = withWorkspace(syntheticIdl);
  try {
    const s = sc(
      await pdaFromIdlTool.handler(
        {
          program: "counter",
          instruction: "nested",
          account: "receipt",
          args: { "params.id": "9", "params.tag": "abcd", "params.wrapped.value": "true" },
          accounts: { authority: AUTHORITY },
        },
        ws.ctx,
      ),
    );
    const counter = findProgramAddress([utf8("counter"), parsePubkey(AUTHORITY)], parsePubkey(COUNTER_ID)).address;
    const exp = expected([utf8("receipt"), counter, Uint8Array.of(9, 0, 0, 0), Uint8Array.of(0xab, 0xcd), Uint8Array.of(1)], COUNTER_ID);
    assert.equal(s["address"], exp.address);
    assert.equal(s["bump"], exp.bump);
    assert.match((s["seeds"] as { description: string }[])[1]?.description ?? "", /account counter = .* \(PDA, bump \d+\)/);

    await assert.rejects(
      pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "receipt" }, ws.ctx),
      (e: unknown) => {
        assert.ok(e instanceof ToolInputError);
        for (const re of [/account "authority"/, /arg "params.id" \(u32\)/, /arg "params.tag" \(\[u8; 2\]\)/, /arg "params.wrapped.value" \(bool\)/]) {
          assert.match(e.message, re);
        }
        return true;
      },
    );
    await assert.rejects(
      pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "receipt", args: { "params.id": "1", "params.tag": "ab", "params.wrapped.value": "true" }, accounts: { authority: AUTHORITY } }, ws.ctx),
      /expected 2 bytes, got 1/,
    );
  } finally {
    ws.cleanup();
  }
});

test("pda_from_idl: cycles and on-chain field seeds are reported as missing", async () => {
  const ws = withWorkspace(syntheticIdl);
  try {
    await assert.rejects(pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "a" }, ws.ctx), /cyclic \(a -> b -> a\)/);
    const b = sc(await pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "a", accounts: { b: OTHER } }, ws.ctx));
    assert.equal(b["address"], expected([parsePubkey(OTHER)], COUNTER_ID).address);
    await assert.rejects(
      pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "owned" }, ws.ctx),
      /account "authority"/,
    );
    const owned = sc(
      await pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "owned", accounts: { "counter.authority": AUTHORITY } }, ws.ctx),
    );
    assert.equal(owned["address"], expected([parsePubkey(AUTHORITY)], COUNTER_ID).address);
  } finally {
    ws.cleanup();
  }
});

test("pda inputs: string lengths are capped in the schemas", () => {
  const derive = derivePdaTool.inputSchema;
  assert.deepEqual(validateInput(derive, { programId: COUNTER_ID, seeds: [{ type: "string", value: "x".repeat(128) }] }), []);
  assert.notDeepEqual(validateInput(derive, { programId: "1".repeat(65), seeds: [] }), []);
  assert.notDeepEqual(validateInput(derive, { programId: COUNTER_ID, seeds: [{ type: "string", value: "x".repeat(129) }] }), []);
  const idl = pdaFromIdlTool.inputSchema;
  const base = { program: "counter", instruction: "initialize", account: "counter" };
  assert.deepEqual(validateInput(idl, { ...base, args: { a: "1" }, accounts: { authority: AUTHORITY } }), []);
  for (const field of ["program", "instruction", "account"] as const) {
    assert.notDeepEqual(validateInput(idl, { ...base, [field]: "n".repeat(129) }), [], field);
  }
  assert.notDeepEqual(validateInput(idl, { ...base, args: { a: "1".repeat(129) } }), []);
  assert.notDeepEqual(validateInput(idl, { ...base, accounts: { authority: "1".repeat(129) } }), []);
});

test("pda_derive rejects an overlong program id quickly", async () => {
  const started = performance.now();
  await assert.rejects(derivePdaTool.handler({ programId: "z".repeat(50_000), seeds: [] }, ctx), ToolInputError);
  assert.ok(performance.now() - started < 1000);
});

test("pda help text documents both MCP and CLI forms", () => {
  const seeds = derivePdaTool.inputSchema.properties["seeds"]?.description ?? "";
  assert.match(seeds, /MCP: \[\{"type"/);
  assert.match(seeds, /CLI: --seeds string:vault/);
  const args = pdaFromIdlTool.inputSchema.properties["args"]?.description ?? "";
  assert.match(args, /MCP: \{"vault_id": "7"\}/);
  assert.match(args, /CLI: --args vault_id=7/);
  const accounts = pdaFromIdlTool.inputSchema.properties["accounts"]?.description ?? "";
  assert.match(accounts, /MCP: \{"authority": "<pubkey>"\}/);
  assert.match(accounts, /CLI: --accounts authority=<pubkey>/);
});

test("pda idl coerce: keeps a __proto__ key as an own, serializable property", () => {
  const out = parsePairs(["__proto__=1", "constructor=2"], "args", "value");
  assert.ok(Object.hasOwn(out, "__proto__"));
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.deepEqual(Object.entries(out), [["__proto__", "1"], ["constructor", "2"]]);
  assert.equal(JSON.stringify(out), '{"__proto__":"1","constructor":"2"}');
  assert.deepEqual(validateInput(pdaFromIdlTool.inputSchema, { program: "counter", instruction: "initialize", account: "counter", args: out }), []);
});

test("pda_from_idl: an ambiguous short account name is reported with its full paths", async () => {
  const idl = {
    ...syntheticIdl,
    instructions: [
      {
        name: "nested",
        discriminator: [1, 2, 3, 4, 5, 6, 7, 8],
        accounts: [
          { name: "left", accounts: [{ name: "vault" }] },
          { name: "right", accounts: [{ name: "vault" }] },
          { name: "receipt", pda: { seeds: [{ kind: "account", path: "vault" }] } },
        ],
        args: [],
      },
    ],
  };
  const ws = withWorkspace(idl);
  try {
    await assert.rejects(
      pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "receipt" }, ws.ctx),
      /account "vault" is ambiguous \(left\.vault, right\.vault\)/,
    );
    // Passing the seed path explicitly resolves it.
    const s = sc(await pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: "receipt", accounts: { vault: OTHER } }, ws.ctx));
    assert.equal(s["address"], expected([parsePubkey(OTHER)], COUNTER_ID).address);
  } finally {
    ws.cleanup();
  }
});

test("pda_from_idl: nested PDAs shared by several seeds are derived once", { timeout: 10_000 }, async () => {
  // p0 = [const, authority]; p_i = [p_{i-1}, p_{i-1}]. Without memoization this needs 2^DEPTH derivations.
  const DEPTH = 40;
  const accounts: unknown[] = [
    { name: "authority" },
    { name: "p0", pda: { seeds: [{ kind: "const", value: c("p") }, { kind: "account", path: "authority" }] } },
  ];
  for (let i = 1; i <= DEPTH; i++) {
    accounts.push({ name: `p${i}`, pda: { seeds: [{ kind: "account", path: `p${i - 1}` }, { kind: "account", path: `p${i - 1}` }] } });
  }
  const idl = { ...syntheticIdl, instructions: [{ name: "nested", discriminator: [1, 2, 3, 4, 5, 6, 7, 8], accounts, args: [] }] };
  const ws = withWorkspace(idl);
  try {
    const program = parsePubkey(COUNTER_ID);
    let prev = findProgramAddress([utf8("p"), parsePubkey(AUTHORITY)], program).address;
    for (let i = 1; i <= DEPTH; i++) prev = findProgramAddress([prev, prev], program).address;
    const s = sc(await pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: `p${DEPTH}`, accounts: { authority: AUTHORITY } }, ws.ctx));
    assert.equal(s["address"], base58Encode(prev));
    // A missing input at the bottom is reported once, also without exponential work.
    await assert.rejects(pdaFromIdlTool.handler({ program: "counter", instruction: "nested", account: `p${DEPTH}` }, ws.ctx), /account "authority"/);
  } finally {
    ws.cleanup();
  }
});

// On-chain seeds: a fake JSON-RPC server (127.0.0.1, ephemeral port) serves encoded accounts.

const COUNTER_DISC = [255, 176, 4, 245, 188, 253, 124, 25];
const OTHER_DISC = [1, 1, 1, 1, 1, 1, 1, 1];
const onchainIdl = {
  ...syntheticIdl,
  accounts: [
    { name: "Counter", discriminator: COUNTER_DISC },
    { name: "Other", discriminator: OTHER_DISC },
  ],
  types: [
    ...syntheticIdl.types,
    { name: "Counter", type: { kind: "struct", fields: [{ name: "authority", type: "pubkey" }, { name: "count", type: "u64" }] } },
    { name: "Other", type: { kind: "struct", fields: [{ name: "authority", type: "pubkey" }] } },
  ],
};
const counterAddress = base58Encode(findProgramAddress([utf8("counter"), parsePubkey(AUTHORITY)], parsePubkey(COUNTER_ID)).address);

function counterData(owner: string, count: bigint): Uint8Array {
  return Uint8Array.from([...COUNTER_DISC, ...parsePubkey(owner), ...u64(count)]);
}

async function withRpc(
  accounts: Record<string, Uint8Array>,
  run: (url: string, calls: () => number) => Promise<void>,
  options: { owner?: string; hang?: boolean } = {},
): Promise<void> {
  let calls = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      calls++;
      if (options.hang) return; // accept the request and never answer
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: number; params: [string] };
      const data = accounts[body.params[0]];
      const value = data === undefined ? null : { lamports: 1, owner: options.owner ?? COUNTER_ID, data: [Buffer.from(data).toString("base64"), "base64"], executable: false };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    await run(`http://127.0.0.1:${addr.port}`, () => calls);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const ownedInput = { program: "counter", instruction: "nested", account: "owned", accounts: { authority: AUTHORITY } };

test("pda_from_idl: a seed that reads a field of another account is read from the validator", async () => {
  const ws = withWorkspace(onchainIdl);
  try {
    await withRpc({ [counterAddress]: counterData(OTHER, 5n) }, async (url, calls) => {
      const s = sc(await pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } }));
      assert.equal(s["address"], expected([parsePubkey(OTHER)], COUNTER_ID).address);
      const seed = (s["seeds"] as { source?: string; description: string }[])[0];
      assert.equal(seed?.source, "onchain");
      assert.match(seed?.description ?? "", /account counter\.authority \(Counter\) = ATokenG.* \(read from /);
      assert.equal(calls(), 1);
    });
  } finally {
    ws.cleanup();
  }
});

test("pda_from_idl: on-chain seed failures become missing inputs with a reason", async () => {
  const ws = withWorkspace(onchainIdl);
  try {
    // Account missing.
    await withRpc({}, async (url) => {
      await assert.rejects(
        pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } }),
        (e: unknown) => {
          assert.ok(e instanceof ToolInputError);
          assert.match(e.message, /could not read "counter" from the validator: account .* does not exist on the validator/);
          assert.match(e.message, /accounts: \{ "counter\.authority"/);
          return true;
        },
      );
    });
    // Wrong account type.
    await withRpc({ [counterAddress]: Uint8Array.from([...OTHER_DISC, ...parsePubkey(OTHER)]) }, async (url) => {
      await assert.rejects(
        pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } }),
        /is a Other account, but the seed expects Counter/,
      );
    });
    // Undecodable data.
    await withRpc({ [counterAddress]: Uint8Array.of(1, 2, 3) }, async (url) => {
      await assert.rejects(
        pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } }),
        /does not match any account type in the IDL/,
      );
    });
    // Validator down: take a free port, close it and point at it.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as { port: number }).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await assert.rejects(
      pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: `http://127.0.0.1:${port}` } }),
      /could not read "counter" from the validator: .+/,
    );
  } finally {
    ws.cleanup();
  }
});

test("pda_from_idl: a user value for the full seed path wins without any RPC call", async () => {
  const ws = withWorkspace(onchainIdl);
  try {
    await withRpc({ [counterAddress]: counterData(OTHER, 5n) }, async (url, calls) => {
      const s = sc(
        await pdaFromIdlTool.handler(
          { ...ownedInput, accounts: { authority: AUTHORITY, "counter.authority": AUTHORITY } },
          { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } },
        ),
      );
      assert.equal(s["address"], expected([parsePubkey(AUTHORITY)], COUNTER_ID).address);
      assert.equal((s["seeds"] as { source?: string }[])[0]?.source, undefined);
      assert.equal(calls(), 0);
    });
  } finally {
    ws.cleanup();
  }
});

test("pda_from_idl: an account owned by another program is not decoded", async () => {
  const ws = withWorkspace(onchainIdl);
  try {
    await withRpc(
      { [counterAddress]: counterData(OTHER, 5n) },
      async (url) => {
        await assert.rejects(
          pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } }),
          (e: unknown) => {
            assert.ok(e instanceof ToolInputError);
            assert.match(e.message, new RegExp(`is not owned by ${COUNTER_ID}`));
            return true;
          },
        );
      },
      { owner: OTHER },
    );
  } finally {
    ws.cleanup();
  }
});

test("pda_from_idl: a validator that never answers becomes a missing input with a timeout reason", { timeout: 10_000 }, async () => {
  const ws = withWorkspace(onchainIdl);
  try {
    await withRpc(
      {},
      async (url) => {
        const started = Date.now();
        await assert.rejects(
          pdaFromIdlTool.handler(ownedInput, { cwd: ws.ctx.cwd, env: { SOLANA_DX_RPC_URL: url } }),
          /could not read "counter" from the validator: .*(timed out|timeout|abort)/i,
        );
        assert.ok(Date.now() - started < 3000);
      },
      { hang: true },
    );
  } finally {
    ws.cleanup();
  }
});
