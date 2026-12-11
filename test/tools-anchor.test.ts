import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import { validateInput } from "../src/mcp/validate.ts";
import { anchorTools, getIdlTool, listProgramsTool } from "../src/tools/anchor.ts";

const fixtureRoot = path.join(import.meta.dirname, "fixtures", "workspace-basic");
const ctx: ToolContext = { cwd: path.join(fixtureRoot, "target", "idl"), env: {} };
const COUNTER = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";

function text(result: ToolResult): string {
  return result.content[0]?.text ?? "";
}

function structured(result: ToolResult): Record<string, unknown> {
  assert.ok(result.structuredContent, "structuredContent present");
  // JSON-safe: survives a round trip unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(result.structuredContent)), result.structuredContent);
  return result.structuredContent;
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-tools-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("anchorTools exposes both tools with valid metadata", () => {
  assert.deepEqual(anchorTools.map((t) => t.name), ["anchor_list_programs", "anchor_get_idl"]);
  assert.equal(listProgramsTool.cli.command, "programs");
  assert.equal(getIdlTool.cli.command, "idl");
  assert.deepEqual(getIdlTool.cli.positional, ["program"]);
  for (const tool of anchorTools) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
      assert.ok(prop.description, `${tool.name}.${key} has a description`);
    }
    assert.match(tool.description, /offline/);
  }
  assert.deepEqual(validateInput(getIdlTool.inputSchema, { program: "counter", view: "full", section: "types" }), []);
  assert.notDeepEqual(validateInput(getIdlTool.inputSchema, { program: "counter", view: "raw" }), []);
  assert.notDeepEqual(validateInput(getIdlTool.inputSchema, { program: "counter", extra: 1 }), []);
  assert.notDeepEqual(validateInput(getIdlTool.inputSchema, {}), []);
});

test("cli suggest lists workspace programs", async () => {
  const suggest = getIdlTool.cli.suggest?.["program"];
  assert.ok(suggest);
  assert.deepEqual(await suggest(ctx), ["counter", "legacy_vault"]);
});

test("anchor_list_programs lists programs, addresses, provider and relative IDL paths", async () => {
  const result = await listProgramsTool.handler({}, ctx);
  const data = structured(result);
  assert.equal(data["workspace"], path.resolve(fixtureRoot));
  assert.deepEqual(data["provider"], { cluster: "Localnet", wallet: "~/.config/solana/id.json" });
  assert.deepEqual(data["programs"], [
    { name: "counter", addresses: { localnet: COUNTER, devnet: COUNTER }, idl: "target/idl/counter.json" },
    { name: "legacy_vault", addresses: { localnet: LOADER }, idl: "target/idl/legacy_vault.json" },
  ]);
  const t = text(result);
  assert.match(t, /Programs \(2\)/);
  assert.match(t, /counter\s+IDL target\/idl\/counter\.json/);
  assert.match(t, /cluster Localnet/);
});

test("anchor_list_programs accepts a workspace input and reports missing IDLs", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, "Anchor.toml"), '[programs.localnet]\nmy_prog = "11111111111111111111111111111111"\n');
    const result = await listProgramsTool.handler({ workspace: dir }, { cwd: os.tmpdir(), env: {} });
    const data = structured(result);
    assert.equal(data["provider"], undefined);
    assert.deepEqual(data["programs"], [
      { name: "my_prog", addresses: { localnet: "11111111111111111111111111111111" }, idl: null },
    ]);
    assert.match(text(result), /no IDL \(run `anchor build`\)/);
  });
});

test("anchor_list_programs fails with ToolInputError outside a workspace", async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(listProgramsTool.handler({}, { cwd: dir, env: {} }), ToolInputError);
  });
});

test("anchor_get_idl summary (0.30+ IDL)", async () => {
  const result = await getIdlTool.handler({ program: "counter" }, ctx);
  const data = structured(result);
  assert.equal(data["name"], "counter");
  assert.equal(data["address"], COUNTER);
  const instructions = data["instructions"] as { name: string; args: string[]; accounts: string[] }[];
  assert.deepEqual(instructions.map((i) => i.name), ["deposit_to_vault", "increment", "initialize", "set_mode"]);
  assert.deepEqual(instructions[3]?.args, ["mode: Mode", "limit: Wrapper<u8>"]);
  assert.deepEqual(data["errors"], [
    { code: 6000, name: "Overflow", msg: "Counter overflow" },
    { code: 6001, name: "Unauthorized", msg: "Signer is not the counter authority" },
    { code: 6002, name: "NameTooLong" },
  ]);
  const t = text(result);
  assert.match(t, /increment\(amount: u64\)/);
  assert.match(t, /counter \(writable, pda\) seeds: "counter", account authority/);
  assert.match(t, /6000 Overflow: Counter overflow/);
  assert.match(t, /6002 NameTooLong/);
});

test("anchor_get_idl summary (legacy IDL) resolves the address and is case/dash-insensitive", async () => {
  const result = await getIdlTool.handler({ program: "Legacy-Vault" }, ctx);
  const data = structured(result);
  assert.equal(data["name"], "legacy_vault");
  assert.equal(data["address"], LOADER);
  assert.equal(data["spec"], "legacy");
  assert.deepEqual(data["accounts"], ["Vault"]);
  assert.deepEqual(data["events"], ["Withdrawn"]);
  const t = text(result);
  assert.match(t, /initializeVault\(vaultId: u64, bump: u8\)/);
  assert.match(t, /vault \(writable, pda\) seeds: "vault", account owner, arg vault_id/);
  assert.match(t, /common\.clock/);
  assert.match(t, /6001 VaultLocked: Vault is locked/);
});

test("anchor_get_idl section + name narrows to one instruction with readable PDA seeds", async () => {
  const result = await getIdlTool.handler({ program: "counter", section: "instructions", name: "increment" }, ctx);
  const data = structured(result);
  assert.equal(data["section"], "instructions");
  assert.equal(data["name"], "increment");
  assert.deepEqual(data["entry"], {
    name: "increment",
    discriminator: [11, 18, 104, 9, 104, 174, 59, 33],
    args: [{ name: "amount", type: "u64" }],
    accounts: [
      {
        name: "counter",
        writable: true,
        signer: false,
        optional: false,
        pda: { seeds: '"counter", account authority' },
        relations: ["authority"],
      },
      { name: "authority", writable: false, signer: true, optional: false },
    ],
  });
  const t = text(result);
  assert.match(t, /seeds: "counter", account authority/);
  assert.doesNotMatch(t, /deposit_to_vault/);
});

test("anchor_get_idl describes nested accounts, pda program and non-printable const seeds", async () => {
  const deposit = structured(await getIdlTool.handler({ program: "counter", name: "deposit_to_vault" }, ctx));
  const accounts = (deposit["entry"] as { accounts: { name: string; pda?: unknown; address?: string }[] }).accounts;
  assert.deepEqual(accounts.find((a) => a.name === "vault_accounts.vault")?.pda, {
    seeds: '"vault", arg vault_id, account authority',
  });
  assert.deepEqual(accounts.find((a) => a.name === "vault_accounts.config")?.pda, {
    seeds: '"config"',
    program: "account config_program",
  });
  assert.equal(accounts.find((a) => a.name === "system_program")?.address, "11111111111111111111111111111111");

  const withdraw = structured(await getIdlTool.handler({ program: "legacy_vault", name: "withdraw" }, ctx));
  const vault = (withdraw["entry"] as { accounts: { name: string; pda?: { seeds: string; program?: string } }[] }).accounts[0];
  assert.equal(vault?.pda?.seeds.startsWith('"vault", bytes [1, 2], bytes [0, 0'), true);
  assert.match(vault?.pda?.program ?? "", /^bytes \[/);
});

test("anchor_get_idl name matching ignores case and underscores (legacy camelCase)", async () => {
  const data = structured(await getIdlTool.handler({ program: "legacy_vault", section: "instructions", name: "initialize_vault" }, ctx));
  assert.equal(data["name"], "initializeVault");
});

test("anchor_get_idl name without section searches every section", async () => {
  const data = structured(await getIdlTool.handler({ program: "counter", name: "Mode" }, ctx));
  assert.equal(data["section"], "types");
  assert.deepEqual(data["entry"], {
    name: "Mode",
    kind: "enum",
    variants: [
      { name: "Idle" },
      { name: "Fixed", fields: ["u64"] },
      { name: "Ranged", fields: [{ name: "min", type: "u64" }, { name: "max", type: "u64" }] },
    ],
  });
  const err = structured(await getIdlTool.handler({ program: "counter", name: "Overflow" }, ctx));
  assert.equal(err["section"], "errors");
  assert.deepEqual(err["entry"], { code: 6000, name: "Overflow", msg: "Counter overflow" });
});

test("anchor_get_idl sections: types, accounts, events, errors", async () => {
  const types = await getIdlTool.handler({ program: "counter", section: "types" }, ctx);
  const typeEntries = structured(types)["entries"] as { name: string; generics?: string[] }[];
  assert.equal(typeEntries.find((t) => t.name === "Ring")?.generics?.join(","), "T,const N: usize");
  assert.match(text(types), /struct Wrapper<T> \{ value: T, enabled: bool \}/);
  assert.match(text(types), /struct Oracle \[bytemuck\]/);

  const accounts = structured(await getIdlTool.handler({ program: "legacy_vault", section: "accounts" }, ctx));
  const vault = (accounts["entries"] as { name: string; fields?: { name: string; type: string }[] }[])[0];
  assert.equal(vault?.name, "Vault");
  assert.deepEqual(vault?.fields?.find((f) => f.name === "delegates"), { name: "delegates", type: "Vec<Pubkey>" });

  const events = structured(await getIdlTool.handler({ program: "legacy_vault", section: "events" }, ctx));
  assert.deepEqual((events["entries"] as { fields: unknown }[])[0]?.fields, [
    { name: "vault", type: "Pubkey" },
    { name: "amount", type: "u64" },
  ]);

  const errors = await getIdlTool.handler({ program: "legacy_vault", section: "errors" }, ctx);
  assert.equal((structured(errors)["entries"] as unknown[]).length, 2);
  assert.match(text(errors), /6000 InsufficientFunds: Insufficient funds/);
});

test("anchor_get_idl view full returns the normalized IDL", async () => {
  const counter = structured(await getIdlTool.handler({ program: "counter", view: "full" }, ctx));
  const idl = counter["idl"] as { address: string; metadata: { name: string }; instructions: unknown[] };
  assert.equal(idl.address, COUNTER);
  assert.equal(idl.metadata.name, "counter");
  assert.equal(idl.instructions.length, 4);

  const legacy = await getIdlTool.handler({ program: "legacy_vault", view: "full" }, ctx);
  const legacyIdl = structured(legacy)["idl"] as { address: string; metadata: { spec: string } };
  assert.equal(legacyIdl.address, LOADER);
  assert.equal(legacyIdl.metadata.spec, "legacy");
  assert.deepEqual(JSON.parse(text(legacy)), legacyIdl);

  const one = structured(await getIdlTool.handler({ program: "counter", view: "full", section: "errors", name: "Overflow" }, ctx));
  assert.deepEqual(one["entry"], { code: 6000, name: "Overflow", msg: "Counter overflow" });
});

test("anchor_get_idl unknown name lists available names", async () => {
  await assert.rejects(
    getIdlTool.handler({ program: "counter", section: "instructions", name: "decrement" }, ctx),
    (err: unknown) =>
      err instanceof ToolInputError &&
      /No instruction named "decrement"/.test(err.message) &&
      /deposit_to_vault, increment, initialize, set_mode/.test(err.message),
  );
  await assert.rejects(
    getIdlTool.handler({ program: "counter", name: "nope" }, ctx),
    (err: unknown) => err instanceof ToolInputError && /instructions: deposit_to_vault/.test(err.message),
  );
});

test("anchor_get_idl unknown program lists available programs", async () => {
  await assert.rejects(
    getIdlTool.handler({ program: "missing" }, ctx),
    (err: unknown) => err instanceof ToolInputError && /Available: counter, legacy_vault/.test(err.message),
  );
});

test("anchor_get_idl reports a missing IDL with an anchor build hint", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, "Anchor.toml"), '[programs.localnet]\nmy_prog = "11111111111111111111111111111111"\n');
    await assert.rejects(
      getIdlTool.handler({ program: "my_prog", workspace: dir }, { cwd: os.tmpdir(), env: {} }),
      (err: unknown) => err instanceof ToolInputError && /anchor build/.test(err.message),
    );
  });
});

test("anchor_get_idl never reads files outside target/idl via Anchor.toml program names", async () => {
  await withTempDir(async (dir) => {
    const root = path.join(dir, "a", "b", "project");
    const outside = path.join(dir, "outside");
    await mkdir(path.join(root, "target", "idl"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(
      path.join(outside, "secret.json"),
      JSON.stringify({ name: "SECRET-OUTSIDE", version: "1", instructions: [{ name: "leak", accounts: [], args: [] }] }),
    );
    await writeFile(path.join(outside, "id.json"), "[1,2,3,99,SECRET-KEY]");
    await writeFile(
      path.join(root, "Anchor.toml"),
      '[programs.localnet]\n"../../../outside/secret" = "S111"\n"../../../outside/id" = "K111"\n',
    );
    const toolCtx: ToolContext = { cwd: os.tmpdir(), env: {} };
    for (const program of ["../../../outside/secret", "../../../outside/id"]) {
      await assert.rejects(
        getIdlTool.handler({ program, workspace: root }, toolCtx),
        (err: unknown) => err instanceof ToolInputError && /not found in the workspace/.test(err.message) && !err.message.includes("SECRET"),
      );
    }
    const listed = await listProgramsTool.handler({ workspace: root }, toolCtx);
    assert.ok(!text(listed).includes("SECRET"));
    const structured = listed.structuredContent as { programs: { name: string; idl: string | null }[]; warnings?: string[] };
    // Rejected names may be echoed in warnings, but never appear as programs or IDL paths.
    assert.ok(structured.programs.every((p) => !p.name.includes("outside") && !(p.idl ?? "").includes("outside")));
    assert.ok((structured.warnings ?? []).length > 0, "skipped names are reported as warnings");
    assert.match(text(listed), /warning: /);
  });
});

test("anchor_get_idl reports invalid JSON without quoting the file", async () => {
  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, "target", "idl"), { recursive: true });
    await writeFile(path.join(dir, "target", "idl", "broken.json"), "{ SECRET-CONTENT");
    await writeFile(path.join(dir, "Anchor.toml"), '[programs.localnet]\nbroken = "B111"\n');
    await assert.rejects(
      getIdlTool.handler({ program: "broken", workspace: dir }, { cwd: os.tmpdir(), env: {} }),
      (err: unknown) => err instanceof ToolInputError && err.message === "broken.json: invalid JSON",
    );
  });
});
