import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findWorkspaceRoot, loadWorkspace, resolveWorkspace } from "../src/anchor/workspace.ts";

const fixtureRoot = path.join(import.meta.dirname, "fixtures", "workspace-basic");
const idlDir = path.join(fixtureRoot, "target", "idl");

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-ws-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("loadWorkspace reads programs, addresses, provider and IDL paths", async () => {
  const ws = await loadWorkspace(fixtureRoot);
  assert.equal(ws.root, path.resolve(fixtureRoot));
  assert.deepEqual(ws.provider, { cluster: "Localnet", wallet: "~/.config/solana/id.json" });
  assert.deepEqual(ws.programs, [
    {
      name: "counter",
      addresses: {
        localnet: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
        devnet: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
      },
      idlPath: path.join(idlDir, "counter.json"),
    },
    {
      name: "legacy_vault",
      addresses: { localnet: "BPFLoaderUpgradeab1e11111111111111111111111" },
      idlPath: path.join(idlDir, "legacy_vault.json"),
    },
  ]);
});

test("findWorkspaceRoot walks up from a nested subdirectory", async () => {
  await withTempDir(async (dir) => {
    const root = path.join(dir, "project");
    const nested = path.join(root, "programs", "counter", "src");
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(root, "Anchor.toml"), '[programs.localnet]\ncounter = "abc"\n');
    assert.equal(await findWorkspaceRoot(nested), root);
    assert.equal(await findWorkspaceRoot(root), root);
    // A directory named Anchor.toml does not count.
    const fake = path.join(dir, "other", "Anchor.toml");
    await mkdir(fake, { recursive: true });
    assert.equal(await findWorkspaceRoot(path.join(dir, "other")), (await findWorkspaceRoot(dir)) ?? null);
  });
});

test("findWorkspaceRoot returns null when nothing is found up to the filesystem root", async () => {
  await withTempDir(async (dir) => {
    // Only meaningful if no ancestor of tmpdir has an Anchor.toml (true on clean machines).
    const ancestor = await findWorkspaceRoot(path.dirname(dir));
    assert.equal(await findWorkspaceRoot(dir), ancestor);
    if (ancestor === null) assert.equal(await findWorkspaceRoot(path.parse(dir).root), null);
  });
});

test("workspace without provider or target/idl, with inline-table program entries and IDL-only programs", async () => {
  await withTempDir(async (dir) => {
    await writeFile(
      path.join(dir, "Anchor.toml"),
      '[programs.localnet]\nbeta = { address = "B111", idl = "x.json" }\nalpha = "A111"\n',
    );
    let ws = await loadWorkspace(dir);
    assert.equal(ws.provider, undefined);
    assert.deepEqual(ws.programs, [
      { name: "alpha", addresses: { localnet: "A111" } },
      { name: "beta", addresses: { localnet: "B111" } },
    ]);

    await mkdir(path.join(dir, "target", "idl"), { recursive: true });
    await writeFile(path.join(dir, "target", "idl", "gamma.json"), "{}");
    await writeFile(path.join(dir, "target", "idl", "notes.txt"), "ignored");
    ws = await loadWorkspace(dir);
    assert.deepEqual(
      ws.programs.map((p) => p.name),
      ["alpha", "beta", "gamma"],
    );
    assert.deepEqual(ws.programs[2], { name: "gamma", addresses: {}, idlPath: path.join(dir, "target", "idl", "gamma.json") });
  });
});

test("loadWorkspace accepts Anchor.toml with [[test.validator.clone]] and [[test.genesis]]", async () => {
  await withTempDir(async (dir) => {
    await writeFile(
      path.join(dir, "Anchor.toml"),
      [
        "[programs.localnet]",
        'counter = "C111"',
        "[provider]",
        'cluster = "Localnet"',
        'wallet = "~/.config/solana/id.json"',
        "[test.validator]",
        'url = "https://api.mainnet-beta.solana.com"',
        "[[test.validator.clone]]",
        'address = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"',
        "[[test.validator.clone]]",
        'address = "PwDiXFxQsGra4sFFTT8r1QWRMd4vfumiWC1jfWNfdYT"',
        "[[test.genesis]]",
        'address = "srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX"',
        'program = "dex.so"',
        "",
      ].join("\n"),
    );
    const ws = await loadWorkspace(dir);
    assert.deepEqual(ws.provider, { cluster: "Localnet", wallet: "~/.config/solana/id.json" });
    assert.deepEqual(ws.programs, [{ name: "counter", addresses: { localnet: "C111" } }]);
  });
});

test("loadWorkspace reports invalid Anchor.toml with the line", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, "Anchor.toml"), "[provider]\ncluster = Localnet\n");
    await assert.rejects(loadWorkspace(dir), /Invalid Anchor\.toml: .*line 2/);
  });
});

test("loadWorkspace fails clearly when Anchor.toml is missing", async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(loadWorkspace(dir), /Cannot read Anchor\.toml/);
  });
});

test("resolveWorkspace priority: override > env > cwd", async () => {
  await withTempDir(async (dir) => {
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    await mkdir(path.join(a, "sub"), { recursive: true });
    await mkdir(b, { recursive: true });
    await writeFile(path.join(a, "Anchor.toml"), "");
    await writeFile(path.join(b, "Anchor.toml"), "");

    const fromCwd = await resolveWorkspace({ cwd: path.join(a, "sub"), env: {} });
    assert.equal(fromCwd.root, a);

    const fromEnv = await resolveWorkspace({ cwd: path.join(a, "sub"), env: { SOLANA_DX_WORKSPACE: b } });
    assert.equal(fromEnv.root, b);

    // Relative override resolved from cwd, wins over env.
    const fromOverride = await resolveWorkspace({ cwd: dir, env: { SOLANA_DX_WORKSPACE: b } }, "a");
    assert.equal(fromOverride.root, a);

    // Override may point at the Anchor.toml file itself; relative env resolved from cwd.
    const fromFile = await resolveWorkspace({ cwd: dir, env: {} }, path.join("b", "Anchor.toml"));
    assert.equal(fromFile.root, b);
    const relEnv = await resolveWorkspace({ cwd: dir, env: { SOLANA_DX_WORKSPACE: "b" } });
    assert.equal(relEnv.root, b);
  });
});

test("resolveWorkspace throws a helpful error when nothing is found", async () => {
  await withTempDir(async (dir) => {
    const missing = path.join(dir, "missing");
    await assert.rejects(
      resolveWorkspace({ cwd: dir, env: {} }, missing),
      (err: Error) => /No Anchor workspace found/.test(err.message) && /Hint:/.test(err.message) && /SOLANA_DX_WORKSPACE/.test(err.message),
    );
    await assert.rejects(
      resolveWorkspace({ cwd: dir, env: { SOLANA_DX_WORKSPACE: missing } }),
      /No Anchor workspace found .*from SOLANA_DX_WORKSPACE/,
    );
    if ((await findWorkspaceRoot(dir)) === null) {
      await assert.rejects(resolveWorkspace({ cwd: dir, env: {} }), /No Anchor workspace found from .*Hint:/);
    }
  });
});

test("loadWorkspace skips traversal program names and never points idlPath outside target/idl", async () => {
  await withTempDir(async (dir) => {
    const root = path.join(dir, "project");
    const outside = path.join(dir, "outside");
    await mkdir(path.join(root, "target", "idl"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "secret.json"), JSON.stringify({ name: "SECRET-OUTSIDE", version: "1", instructions: [] }));
    await writeFile(path.join(outside, "id.json"), "[1,2,3]");
    await writeFile(path.join(root, "target", "idl", "good.json"), "{}");
    await writeFile(
      path.join(root, "Anchor.toml"),
      [
        "[programs.localnet]",
        '"../../../outside/secret" = "S111"',
        '"../../outside/id" = "K111"',
        '"..\\\\..\\\\outside\\\\secret" = "W111"',
        '"a/b" = "P111"',
        'good = "G111"',
        'inline = { address = "I111", idl = "../../outside/secret.json" }',
        "",
      ].join("\n"),
    );
    const ws = await loadWorkspace(root);
    assert.deepEqual(
      ws.programs.map((p) => p.name),
      ["good", "inline"],
    );
    assert.equal(ws.programs[0]?.idlPath, path.join(root, "target", "idl", "good.json"));
    // The explicit `idl` field is ignored; there is no target/idl/inline.json.
    assert.equal(ws.programs[1]?.idlPath, undefined);
    assert.equal(ws.warnings?.length, 4);
    for (const w of ws.warnings ?? []) assert.match(w, /^Skipped program .* in \[programs\.localnet\]/);
    assert.ok(!JSON.stringify(ws).includes("SECRET"));
  });
});

test("loadWorkspace ignores symlinked IDL files", async (t) => {
  await withTempDir(async (dir) => {
    const root = path.join(dir, "project");
    const idl = path.join(root, "target", "idl");
    const outside = path.join(dir, "outside");
    await mkdir(idl, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "secret.json"), "{}");
    await writeFile(path.join(root, "Anchor.toml"), '[programs.localnet]\nlinked = "L111"\n');
    try {
      await symlink(path.join(outside, "secret.json"), path.join(idl, "linked.json"), "file");
      await symlink(path.join(outside, "secret.json"), path.join(idl, "extra.json"), "file");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      t.skip("symlink creation not permitted (EPERM); enable Developer Mode on Windows to run this test");
      return;
    }
    const ws = await loadWorkspace(root);
    assert.deepEqual(ws.programs, [{ name: "linked", addresses: { localnet: "L111" } }]);
    assert.ok(ws.warnings?.some((w) => w.includes("extra.json")));
  });
});

test("loadWorkspace ignores a target/idl directory that links outside the workspace", async (t) => {
  await withTempDir(async (dir) => {
    const root = path.join(dir, "project");
    const outside = path.join(dir, "outside");
    await mkdir(path.join(root, "target"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "other.json"), "{}");
    await writeFile(path.join(root, "Anchor.toml"), '[programs.localnet]\nother = "O111"\n');
    try {
      // "junction" needs no privileges on Windows; elsewhere it is a plain directory symlink.
      await symlink(outside, path.join(root, "target", "idl"), "junction");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      t.skip("directory link creation not permitted (EPERM)");
      return;
    }
    const ws = await loadWorkspace(root);
    assert.deepEqual(ws.programs, [{ name: "other", addresses: { localnet: "O111" } }]);
    assert.ok(ws.warnings?.some((w) => /resolves outside the workspace/.test(w)));
  });
});

test("keypair-named files in target/idl are skipped with a warning", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const pathMod = await import("node:path");
  const root = await mkdtemp(pathMod.join(os.tmpdir(), "sdx-keyname-"));
  try {
    await writeFile(pathMod.join(root, "Anchor.toml"), '[programs.localnet]\nid = "11111111111111111111111111111111"\n');
    await mkdir(pathMod.join(root, "target", "idl"), { recursive: true });
    await writeFile(pathMod.join(root, "target", "idl", "id.json"), "[1,2,3]");
    await writeFile(pathMod.join(root, "target", "idl", "deploy-keypair.json"), "[1,2,3]");
    const ws = await loadWorkspace(root);
    for (const p of ws.programs) assert.equal(p.idlPath, undefined, `${p.name} must not get an IDL path`);
    assert.ok(ws.programs.every((p) => p.name !== "deploy-keypair"));
    assert.ok((ws.warnings ?? []).some((w) => w.includes("keypair")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
