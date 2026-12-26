/**
 * Targeted coverage gate for the write-fence and recovery core.
 *
 * Bun's built-in `coverageThreshold` is repository-wide. This script runs the
 * full suite once with an lcov profile and enforces per-file floors on the
 * modules where a silent regression would touch user assets:
 *
 *   core/policy.ts          — write allow-list / credentials fence
 *   modules/skills/unify.ts — symlink convergence + rollback
 *   modules/skills/isolation.ts — plan/apply/restore
 *
 * A repository-wide floor is kept as a coarse backstop. Thresholds are lines,
 * not branches, because Bun reports both but line coverage is stable across
 * platforms. Raise a floor only with tests that pin the new behaviour.
 *
 * Usage: bun run scripts/coverage-gate.ts [--json]
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const FLOORS: Record<string, number> = {
  "src/core/policy.ts": 85,
  "src/core/env.ts": 90,
  "src/core/runner.ts": 80,
  "src/core/acl.ts": 75,
  "src/modules/skills/isolation.ts": 85,
  "src/modules/skills/isolation-plan.ts": 85,
  "src/modules/skills/isolation-restore.ts": 85,
  "src/modules/skills/unify.ts": 75,
  "src/modules/skills/unify-signature.ts": 75,
  "src/modules/skills/inventory-fingerprint.ts": 85,
  "src/modules/skills/audit-engines.ts": 80,
};
const GLOBAL_FLOOR = 75;

interface FileCoverage {
  linesFound: number;
  linesHit: number;
}

const root = join(import.meta.dir, "..");
const coverageDir = mkdtempSync(join(tmpdir(), "devkit-lcov-"));

function parseLcov(text: string): Map<string, FileCoverage> {
  const out = new Map<string, FileCoverage>();
  let current: string | null = null;
  let found = 0;
  let hit = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = line.slice(3);
      found = 0;
      hit = 0;
    } else if (line.startsWith("DA:")) {
      const [, count = "0"] = line.slice(3).split(",");
      found += 1;
      if (Number(count) > 0) hit += 1;
    } else if (line === "end_of_record" && current) {
      out.set(current, { linesFound: found, linesHit: hit });
      current = null;
    }
  }
  return out;
}

async function main(): Promise<void> {
  const json = Bun.argv.includes("--json");
  const proc = Bun.spawn(
    [
      process.execPath,
      "test",
      "--timeout=30000",
      "--coverage-reporter=lcov",
      `--coverage-dir=${coverageDir}`,
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  const code = await proc.exited;
  if (code !== 0) {
    rmSync(coverageDir, { recursive: true, force: true });
    console.error(`coverage: test suite failed with exit ${code}`);
    process.exit(code);
  }

  let lcov: string;
  try {
    lcov = readFileSync(join(coverageDir, "lcov.info"), "utf8");
  } finally {
    rmSync(coverageDir, { recursive: true, force: true });
  }
  const coverage = parseLcov(lcov);

  let globalFound = 0;
  let globalHit = 0;
  for (const entry of coverage.values()) {
    globalFound += entry.linesFound;
    globalHit += entry.linesHit;
  }
  const globalPct = globalFound === 0 ? 0 : (globalHit / globalFound) * 100;

  const rows: Array<{ file: string; pct: number; floor: number; ok: boolean }> = [];
  for (const [rel, floor] of Object.entries(FLOORS)) {
    const absolute = join(root, rel);
    const entry =
      coverage.get(absolute) ??
      [...coverage.entries()].find(
        ([file]) => relative(root, file).split("\\").join("/") === rel,
      )?.[1];
    const pct = entry && entry.linesFound > 0 ? (entry.linesHit / entry.linesFound) * 100 : 0;
    rows.push({ file: rel, pct, floor, ok: pct >= floor });
  }

  const globalOk = globalPct >= GLOBAL_FLOOR;
  if (json) {
    console.log(
      JSON.stringify(
        { global: { pct: globalPct, floor: GLOBAL_FLOOR, ok: globalOk }, files: rows },
        null,
        2,
      ),
    );
  } else {
    console.log("Coverage gate (lines)");
    for (const row of rows) {
      console.log(
        `  ${row.ok ? "OK  " : "FAIL"} ${row.file.padEnd(36)} ${row.pct.toFixed(2).padStart(6)}%  floor ${row.floor}%`,
      );
    }
    console.log(
      `  ${globalOk ? "OK  " : "FAIL"} ${"all files".padEnd(36)} ${globalPct.toFixed(2).padStart(6)}%  floor ${GLOBAL_FLOOR}%`,
    );
  }

  if (!globalOk || rows.some((row) => !row.ok)) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
