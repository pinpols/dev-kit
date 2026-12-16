import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildRegistry } from "../src/commands/index.ts";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") || p.endsWith(".tsx") ? [p] : [];
  });

// `walk` yields platform-separated paths; compare with forward slashes so the
// allow-list suffix checks hold on Windows too.
const slashed = (p: string): string => p.split("\\").join("/");

const root = join(import.meta.dir, "..", "src");

for (const layer of ["core", "modules", "adapters"]) {
  test(`${layer}/ never touches the terminal or imports the presentation layers`, () => {
    const bad: string[] = [];
    let files: string[] = [];
    try {
      files = walk(join(root, layer));
    } catch {}
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (/process\.(stdout|stdin|stderr)(?!\.isTTY)|console\.(log|error|warn|info)/.test(text))
        bad.push(`${f}: terminal I/O`);
      for (const m of text.matchAll(/from\s+["']([^"']+)["']/g)) {
        if (/(^|\/)(cli|ui|workbench|commands)\//.test(m[1]!)) bad.push(`${f}: imports ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
}

test("no shell string execution outside tests", () => {
  const bad: string[] = [];
  for (const f of walk(root)) {
    const text = readFileSync(f, "utf8");
    if (/shell\s*:\s*true|Bun\.\$|child_process.*\bexec\(|\beval\(/.test(text)) bad.push(f);
  }
  expect(bad).toEqual([]);
});

test("only core/runner.ts spawns processes", () => {
  const bad = walk(root).filter(
    (f) =>
      !slashed(f).endsWith("core/runner.ts") &&
      /Bun\.spawn|child_process|execSync|spawnSync/.test(readFileSync(f, "utf8")),
  );
  expect(bad).toEqual([]);
});

test("only core/db.ts imports bun:sqlite", () => {
  const bad = walk(root).filter(
    (f) =>
      !slashed(f).endsWith("core/db.ts") &&
      /from\s+["']bun:sqlite["']/.test(readFileSync(f, "utf8")),
  );
  expect(bad).toEqual([]);
});

test("shell scripts under scripts/ never use eval", () => {
  const scriptsDir = join(import.meta.dir, "..", "scripts");
  const bad = readdirSync(scriptsDir)
    .filter((n) => n.endsWith(".sh"))
    .filter((n) => /\beval\b/.test(readFileSync(join(scriptsDir, n), "utf8")));
  expect(bad).toEqual([]);
});

test("mutating commands enforce fail-closed authorization (mutates <-> requiresYes + --yes)", () => {
  const reg = buildRegistry();
  const specs: import("../src/cli/spec.ts").CommandSpec[] = [];
  const visit = (node: import("../src/cli/registry.ts").Node) => {
    if (node.spec) specs.push(node.spec);
    for (const child of node.children.values()) visit(child);
  };
  visit(reg.root);
  const bad: string[] = [];
  for (const spec of specs) {
    const id = spec.path.join(" ");
    const hasYesFlag = (spec.options ?? []).some((o) => o.flags.includes("--yes"));
    if (Boolean(spec.mutates) !== Boolean(spec.requiresYes)) {
      bad.push(`${id}: mutates/requiresYes mismatch`);
    }
    if (spec.mutates && !hasYesFlag) {
      bad.push(`${id}: mutates without --yes option`);
    }
  }
  expect(bad).toEqual([]);
});

test("core/modules/adapters have no top-level process.env or homedir() reads", () => {
  const bad: string[] = [];
  for (const layer of ["core", "modules", "adapters"]) {
    let files: string[] = [];
    try {
      files = walk(join(root, layer));
    } catch {}
    for (const f of files) {
      for (const line of readFileSync(f, "utf8").split("\n")) {
        if (/^(?:export\s+)?(?:const|let)\b.*\b(?:process\.env|homedir\(\))/.test(line)) {
          bad.push(`${f}: ${line.trim()}`);
        }
      }
    }
  }
  expect(bad).toEqual([]);
});

test("ink and react are only imported inside src/workbench/", () => {
  const bad: string[] = [];
  for (const f of walk(root)) {
    if (slashed(f).includes("/src/workbench/")) continue;
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/from\s+["']([^"']+)["']/g)) {
      if (m[1] === "ink" || m[1] === "react" || m[1]?.startsWith("react/")) {
        bad.push(`${f}: imports ${m[1]}`);
      }
    }
  }
  expect(bad).toEqual([]);
});

test("src/ never calls process.exit() directly (probe S2: truncates piped stdout)", () => {
  const bad: string[] = [];
  for (const f of walk(root)) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
      if (/\bprocess\.exit\s*\(/.test(code)) bad.push(`${f}: ${line.trim()}`);
    }
  }
  expect(bad).toEqual([]);
});

test("PowerShell scripts under scripts/ never invoke Invoke-Expression / iex", () => {
  const scriptsDir = join(import.meta.dir, "..", "scripts");
  const bad: string[] = [];
  for (const name of readdirSync(scriptsDir).filter((n) => n.endsWith(".ps1"))) {
    const lines = readFileSync(join(scriptsDir, name), "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || /^Write-Host\b/i.test(trimmed)) continue;
      if (/\b(?:Invoke-Expression|iex)\b/i.test(trimmed)) {
        bad.push(`${name}: ${trimmed}`);
      }
    }
  }
  expect(bad).toEqual([]);
});
