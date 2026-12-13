import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const UI = join(import.meta.dirname, "..", "ui");
const I18N = join(UI, "i18n");

function load(file: string): Record<string, string> {
  return JSON.parse(readFileSync(join(I18N, file), "utf8"));
}

function placeholders(s: string): string[] {
  return [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
}

const namespaces = readdirSync(I18N)
  .filter((f) => f.endsWith(".en.json"))
  .map((f) => f.replace(/\.en\.json$/, ""));

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".js")) out.push(p);
  }
  return out;
}

test("app namespace exists", () => {
  assert.ok(namespaces.includes("app"));
});

for (const ns of namespaces) {
  test(`${ns}: en and es have the same keys, non-empty, same placeholders`, () => {
    const en = load(`${ns}.en.json`);
    const es = load(`${ns}.es.json`);
    assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      assert.ok(typeof v === "string" && v.trim() !== "", `en ${k} is empty`);
      assert.ok(typeof es[k] === "string" && es[k]!.trim() !== "", `es ${k} is empty`);
      assert.deepEqual(placeholders(es[k]!), placeholders(v), `placeholders differ for ${k}`);
    }
  });
}

test("every t(\"...\") key used under ui/js exists in the merged en files", () => {
  const merged: Record<string, string> = {};
  for (const ns of namespaces) Object.assign(merged, load(`${ns}.en.json`));
  const missing: string[] = [];
  for (const file of walk(join(UI, "js"))) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?<![\w$])t\(\s*(["'`])([^"'`$\\]+)\1/g)) {
      const key = m[2]!;
      if (!(key in merged)) missing.push(`${file}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});
