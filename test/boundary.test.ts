import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });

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
      !f.endsWith("core/runner.ts") &&
      /Bun\.spawn|child_process|execSync|spawnSync/.test(readFileSync(f, "utf8")),
  );
  expect(bad).toEqual([]);
});

test("only core/db.ts imports bun:sqlite", () => {
  const bad = walk(root).filter(
    (f) => !f.endsWith("core/db.ts") && /from\s+["']bun:sqlite["']/.test(readFileSync(f, "utf8")),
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
