import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_VALIDATOR_IMAGE,
  buildDockerArgs,
  isMountSafePath,
  findWorkspacePrograms,
  parseValidatorArgs,
  runValidator,
  seccompProfilePath,
} from "../src/cli/validator.ts";
import type { ValidatorOptions } from "../src/cli/validator.ts";
import { ToolInputError } from "../src/mcp/types.ts";

const COUNTER = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";
const VAULT = "BPFLoaderUpgradeab1e11111111111111111111111";
const OTHER = "11111111111111111111111111111111";

const defaults: ValidatorOptions = {
  image: DEFAULT_VALIDATOR_IMAGE,
  port: 8899,
  programs: true,
  detach: false,
  name: "solana-dx-validator",
  extraArgs: [],
};

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-validator-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Workspace with counter (.so present), vault (.so missing), multi (no localnet, two addresses) and keypair files. */
async function makeWorkspace(root: string): Promise<string> {
  const deploy = path.join(root, "target", "deploy");
  await mkdir(deploy, { recursive: true });
  await writeFile(
    path.join(root, "Anchor.toml"),
    [
      "[programs.localnet]",
      `counter = "${COUNTER}"`,
      `vault = "${VAULT}"`,
      "[programs.devnet]",
      `counter = "${OTHER}"`,
      `single = "${OTHER}"`,
      `multi = "${COUNTER}"`,
      "[programs.mainnet]",
      `multi = "${VAULT}"`,
      "",
    ].join("\n"),
  );
  await writeFile(path.join(deploy, "counter.so"), "elf");
  await writeFile(path.join(deploy, "single.so"), "elf");
  await writeFile(path.join(deploy, "multi.so"), "elf");
  await writeFile(path.join(deploy, "counter-keypair.json"), "[1,2,3]");
  await writeFile(path.join(deploy, "vault-keypair.json"), "[1,2,3]");
  // A directory named like a program binary must not be mounted.
  await mkdir(path.join(deploy, "dir.so"));
  return deploy;
}

test("parseValidatorArgs returns defaults", () => {
  assert.deepEqual(parseValidatorArgs([]), defaults);
  assert.equal(DEFAULT_VALIDATOR_IMAGE, "ghcr.io/habibjassir/solana-dx-validator:4.5.0");
});

test("parseValidatorArgs reads every option and passes the rest after --", () => {
  assert.deepEqual(
    parseValidatorArgs([
      "--image", "local/validator:dev",
      "--port", "18899",
      "--workspace", "../app",
      "--no-programs",
      "--detach",
      "--name", "my-validator.1",
      "--",
      "--slots-per-epoch", "32",
      "--help",
    ]),
    {
      image: "local/validator:dev",
      port: 18899,
      workspace: "../app",
      programs: false,
      detach: true,
      name: "my-validator.1",
      extraArgs: ["--slots-per-epoch", "32", "--help"],
    },
  );
  assert.deepEqual(parseValidatorArgs(["--port=7000", "--image=x:1"]), { ...defaults, port: 7000, image: "x:1" });
  assert.deepEqual(parseValidatorArgs(["--"]), defaults);
});

test("parseValidatorArgs rejects bad input with ToolInputError", () => {
  const bad: string[][] = [
    ["--port", "0"],
    ["--port", "65535"],
    ["--port", "abc"],
    ["--port", "88.5"],
    ["--port", "-1"],
    ["--port", "9900"],
    ["--port", "9899"],
    ["--port"],
    ["--image"],
    ["--image", "--detach"],
    ["--image", "bad image"],
    ["--image="],
    ["--name", "-bad"],
    ["--name", "a/b"],
    ["--name", "--"],
    ["--detach=yes"],
    ["--unknown"],
    ["stray"],
  ];
  for (const argv of bad) {
    assert.throws(() => parseValidatorArgs(argv), ToolInputError, JSON.stringify(argv));
  }
});

test("buildDockerArgs binds ports to 127.0.0.1 and mounts each .so read-only", () => {
  const programs = [
    { name: "counter", address: COUNTER, soPath: "/ws/target/deploy/counter.so" },
    { name: "vault", address: VAULT, soPath: "/ws/target/deploy/vault.so" },
  ];
  const args = buildDockerArgs({ ...defaults, extraArgs: ["--slots-per-epoch", "32"] }, "/pkg/docker/validator/seccomp.json", programs);
  assert.deepEqual(args, [
    "run", "--rm", "--init",
    "--name", "solana-dx-validator",
    "-p", "127.0.0.1:8899:8899",
    "-p", "127.0.0.1:8900:8900",
    "-p", "127.0.0.1:9900:9900",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--security-opt", "seccomp=/pkg/docker/validator/seccomp.json",
    "--mount", "type=bind,source=/ws/target/deploy/counter.so,target=/programs/counter.so,readonly",
    "--mount", "type=bind,source=/ws/target/deploy/vault.so,target=/programs/vault.so,readonly",
    DEFAULT_VALIDATOR_IMAGE,
    "--bpf-program", COUNTER, "/programs/counter.so",
    "--bpf-program", VAULT, "/programs/vault.so",
    "--slots-per-epoch", "32",
  ]);
  // Every mount is a single read-only .so file.
  args.forEach((a, i) => {
    if (a === "--mount") assert.match(args[i + 1] ?? "", /^type=bind,source=[^,=]+\.so,target=\/programs\/[A-Za-z0-9_-]+\.so,readonly$/);
  });
  assert.ok(!args.some((a) => a.includes("keypair")));
});

test("buildDockerArgs with a custom port, detach and no programs", () => {
  assert.deepEqual(buildDockerArgs({ ...defaults, port: 18899, detach: true, name: "v", image: "img:1" }, "C:\\pkg\\seccomp.json", []), [
    "run", "--rm", "--init", "--detach",
    "--name", "v",
    "-p", "127.0.0.1:18899:8899",
    "-p", "127.0.0.1:18900:8900",
    "-p", "127.0.0.1:9900:9900",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--security-opt", "seccomp=C:\\pkg\\seccomp.json",
    "img:1",
  ]);
});

test("isMountSafePath rejects comma, equals and extra colons but accepts Windows drive letters", () => {
  assert.equal(isMountSafePath("/ws/a,b/x.so"), false);
  assert.equal(isMountSafePath("/ws/a=b/x.so"), false);
  assert.equal(isMountSafePath("/ws/a:b/x.so"), false);
  assert.equal(isMountSafePath("C:\\ws\\a:b\\x.so"), false);
  assert.equal(isMountSafePath("C:\\ws\\target\\deploy\\x.so"), true);
  assert.equal(isMountSafePath("c:/ws/x.so"), true);
  assert.equal(isMountSafePath("/ws/target/deploy/x.so"), true);
});

test("findWorkspacePrograms picks localnet (else the only) address and existing .so files only", async () => {
  await withTempDir(async (dir) => {
    const deploy = await makeWorkspace(dir);
    const programs = await findWorkspacePrograms({ cwd: dir, env: {} });
    assert.deepEqual(programs, [
      { name: "counter", address: COUNTER, soPath: path.join(deploy, "counter.so") },
      { name: "single", address: OTHER, soPath: path.join(deploy, "single.so") },
    ]);
    // vault: .so missing; multi: no localnet address and two candidates. Keypairs are never referenced.
    assert.ok(!JSON.stringify(programs).includes("keypair"));
    // Same result through an explicit workspace path and through SOLANA_DX_WORKSPACE.
    assert.deepEqual(await findWorkspacePrograms({ cwd: os.tmpdir(), env: {} }, dir), programs);
    assert.deepEqual(await findWorkspacePrograms({ cwd: os.tmpdir(), env: { SOLANA_DX_WORKSPACE: dir } }), programs);
  });
});

test("findWorkspacePrograms skips a program whose .so is a directory", async () => {
  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, "target", "deploy", "counter.so"), { recursive: true });
    await writeFile(path.join(dir, "Anchor.toml"), `[programs.localnet]\ncounter = "${COUNTER}"\n`);
    assert.deepEqual(await findWorkspacePrograms({ cwd: dir, env: {} }), []);
  });
});

test("findWorkspacePrograms throws when there is no workspace", async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(findWorkspacePrograms({ cwd: dir, env: {} }, path.join(dir, "missing")));
  });
});

test("seccompProfilePath points at the shipped profile with io_uring allowed", async () => {
  const { readFile } = await import("node:fs/promises");
  const profile = JSON.parse(await readFile(seccompProfilePath(), "utf8")) as { syscalls: { names: string[]; action: string }[] };
  const allowed = profile.syscalls.filter((s) => s.action === "SCMP_ACT_ALLOW").flatMap((s) => s.names);
  for (const name of ["io_uring_setup", "io_uring_enter", "io_uring_register"]) assert.ok(allowed.includes(name), name);
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (t: string) => void out.push(t), stderr: (t: string) => void err.push(t) } };
}

test("runValidator checks docker, prints the programs and runs the container", async () => {
  await withTempDir(async (dir) => {
    const deploy = await makeWorkspace(dir);
    const calls: string[][] = [];
    const { out, err, io } = capture();
    const code = await runValidator(["--port", "18899", "--", "--slots-per-epoch", "32"], { cwd: dir, env: {} }, io, async (args) => {
      calls.push(args);
      return calls.length === 1 ? 0 : 3;
    });
    assert.equal(code, 3, "returns the docker exit code");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]?.slice(0, 1), ["version"]);
    assert.deepEqual(
      calls[1],
      buildDockerArgs(
        { ...defaults, port: 18899, extraArgs: ["--slots-per-epoch", "32"] },
        seccompProfilePath(),
        [
          { name: "counter", address: COUNTER, soPath: path.join(deploy, "counter.so") },
          { name: "single", address: OTHER, soPath: path.join(deploy, "single.so") },
        ],
      ),
    );
    const stdout = out.join("");
    assert.match(stdout, /Loading 2 workspace programs/);
    assert.match(stdout, new RegExp(`counter\\s+${COUNTER}`));
    assert.match(stdout, /http:\/\/127\.0\.0\.1:18899/);
    assert.match(err.join(""), /vault: target\/deploy\/vault\.so not found/);
    assert.match(err.join(""), /multi: no \[programs\.localnet\] address/);
  });
});

test("runValidator explains how to get Docker when it is unavailable", async () => {
  await withTempDir(async (dir) => {
    const calls: string[][] = [];
    const { err, io } = capture();
    const code = await runValidator(["--no-programs"], { cwd: dir, env: {} }, io, async (args) => {
      calls.push(args);
      return 127;
    });
    assert.equal(code, 1);
    assert.equal(calls.length, 1, "never runs the container");
    assert.match(err.join(""), /Docker Desktop/);
  });
});

test("runValidator without a workspace starts with no programs; an explicit bad workspace fails", async () => {
  await withTempDir(async (dir) => {
    const empty = path.join(dir, "empty");
    await mkdir(empty);
    const calls: string[][] = [];
    const spawn = async (args: string[]) => {
      calls.push(args);
      return 0;
    };
    const a = capture();
    // Only meaningful if no ancestor of tmpdir has an Anchor.toml (true on clean machines).
    assert.equal(await runValidator([], { cwd: empty, env: {} }, a.io, spawn), 0);
    assert.equal(calls.length, 2);
    assert.ok(!calls[1]?.includes("-v"));

    const b = capture();
    calls.length = 0;
    assert.equal(await runValidator(["--workspace", path.join(dir, "missing")], { cwd: empty, env: {} }, b.io, spawn), 1);
    assert.equal(calls.length, 0);
    assert.match(b.err.join(""), /No Anchor workspace found/);
  });
});

test("runValidator prints help and reports usage errors with exit code 2", async () => {
  const spawn = async () => {
    throw new Error("must not spawn");
  };
  const h = capture();
  assert.equal(await runValidator(["--help"], { cwd: ".", env: {} }, h.io, spawn), 0);
  assert.match(h.out.join(""), /Usage: solana-dx validator/);
  const u = capture();
  assert.equal(await runValidator(["--port", "x"], { cwd: ".", env: {} }, u.io, spawn), 2);
  assert.match(u.err.join(""), /Invalid --port/);
});
