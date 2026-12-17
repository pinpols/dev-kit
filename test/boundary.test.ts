import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { AGENT_CATALOG } from "../src/adapters/agent-catalog.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { VERSION } from "../src/version.ts";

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

test("offline invariant: src/ never calls network or server APIs", () => {
  const bad: string[] = [];
  for (const f of walk(root)) {
    const text = readFileSync(f, "utf8");
    if (
      /\b(?:fetch|Bun\.serve)\s*\(|from\s+["']node:(?:http|https|net|tls|dgram)["']|\bnew\s+WebSocket\s*\(/.test(
        text,
      )
    ) {
      bad.push(f);
    }
  }
  expect(bad).toEqual([]);
});

test("package.json dependency allowlist (AGENTS.md zero-dep core contract)", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as {
    version: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(["ink", "react"]);
  expect(Object.keys(pkg.devDependencies ?? {}).sort()).toEqual([
    "@biomejs/biome",
    "@types/bun",
    "@types/react",
    "typescript",
  ]);
  expect(VERSION).toBe(pkg.version);
});

test("coding standards: no bare TODO/FIXME/XXX markers in src/ and explicit any ceiling", () => {
  const todos: string[] = [];
  let anyCount = 0;
  for (const f of walk(root)) {
    const lines = readFileSync(f, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (/\b(?:TODO|FIXME|XXX)\b/.test(line)) {
        todos.push(`${slashed(f)}:${i + 1}: ${line.trim()}`);
      }
      const matches = line.match(/:\s*any\b|\bas\s+any\b/g);
      if (matches) anyCount += matches.length;
    }
  }
  expect(todos).toEqual([]);
  expect(anyCount).toBeLessThanOrEqual(19);
});

test("strict unidirectional layer DAG and zero circular imports in src/", () => {
  const files = walk(root).map(slashed);
  const srcPrefix = `${slashed(root)}/`;
  const layerOf = (file: string): string => {
    const rel = file.startsWith(srcPrefix) ? file.slice(srcPrefix.length) : file;
    const idx = rel.indexOf("/");
    return idx === -1 ? "root" : rel.slice(0, idx);
  };

  const layerViolations: string[] = [];
  const graph = new Map<string, string[]>();

  for (const f of files) {
    const lay = layerOf(f);
    const deps: string[] = [];
    const text = readFileSync(f, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/from\s+["'](\.[^"']+)["']/);
      if (!m) continue;
      const target = slashed(normalize(join(dirname(f), m[1]!)));
      if (!target.startsWith(srcPrefix)) continue;
      const isTypeOnly = /^\s*import\s+type\b/.test(line);
      if (!isTypeOnly && (target.endsWith(".ts") || target.endsWith(".tsx"))) deps.push(target);
      const tlay = layerOf(target);
      if (lay === "core" && tlay !== "core" && tlay !== "migrations" && tlay !== "root") {
        layerViolations.push(`${f} -> ${target}`);
      }
      if (lay === "adapters" && tlay !== "core" && tlay !== "adapters" && tlay !== "root") {
        layerViolations.push(`${f} -> ${target}`);
      }
      if (lay === "ui" && ["workbench", "commands", "cli"].includes(tlay)) {
        layerViolations.push(`${f} -> ${target}`);
      }
      if (lay === "cli" && ["modules", "adapters", "commands", "workbench"].includes(tlay)) {
        layerViolations.push(`${f} -> ${target}`);
      }
    }
    graph.set(f, deps);
  }
  expect(layerViolations).toEqual([]);

  // DFS cycle detection
  const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  const cycles: string[] = [];
  const stack: string[] = [];
  const dfs = (u: string) => {
    state.set(u, 1);
    stack.push(u);
    for (const v of graph.get(u) ?? []) {
      if (!graph.has(v)) continue;
      const st = state.get(v) ?? 0;
      if (st === 1) {
        const start = stack.indexOf(v);
        cycles.push([...stack.slice(start), v].map((p) => p.slice(srcPrefix.length)).join(" -> "));
      } else if (st === 0) {
        dfs(v);
      }
    }
    stack.pop();
    state.set(u, 2);
  };
  for (const f of files) {
    if ((state.get(f) ?? 0) === 0) dfs(f);
  }
  expect(cycles).toEqual([]);
});

test("AGENT_CATALOG stays aligned with config/agents.toml [skills]", () => {
  const tomlText = readFileSync(join(import.meta.dir, "..", "config", "agents.toml"), "utf8");
  const parsed = Bun.TOML.parse(tomlText) as { skills?: Record<string, string[]> };
  const tomlKeys = Object.keys(parsed.skills ?? {}).filter(
    (k) => k !== "CC Switch" && k !== "Global",
  );
  const catalogKeys = AGENT_CATALOG.map((e) => e.tomlKey);
  expect(catalogKeys).toEqual(tomlKeys);
  for (const entry of AGENT_CATALOG) {
    expect(entry.skillsDirs).toEqual(parsed.skills?.[entry.tomlKey] ?? []);
  }
});
