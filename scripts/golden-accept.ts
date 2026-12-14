/**
 * Review-style updater for the frozen golden corpus.
 *
 * The corpus is a behavioural baseline, not generated documentation. Normal
 * runs stay read-only: `--check` replays the cases and reports drift. Writing
 * requires an explicit `--accept`, and the resulting JSON should be reviewed in
 * the diff before committing. Parser fixtures and schema hashes are preserved.
 *
 * Usage:
 *   bun run scripts/golden-accept.ts --check
 *   bun run scripts/golden-accept.ts --accept
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARGV_OVERRIDE,
  ENV_EXIT,
  LOOSE,
  normalizeGolden,
  ORDER,
  runGoldenCase,
  setupGoldenHome,
  shape,
} from "./golden-cases.ts";

type Dict = Record<string, any>;

const corpusPath = join(import.meta.dir, "..", "test", "fixtures", "golden", "corpus.json");
const corpus = JSON.parse(readFileSync(corpusPath, "utf8")) as Dict;

const accept = Bun.argv.includes("--accept");
const check = Bun.argv.includes("--check");
if (accept === check) {
  console.error("用法: bun run scripts/golden-accept.ts --check | --accept");
  process.exit(2);
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Dict)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, inner]) => [key, sortDeep(inner)]),
    );
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function main(): Promise<void> {
  const home = setupGoldenHome();
  const cases = corpus.cases as Dict;
  const next: Dict = {};
  const changed: string[] = [];
  const exitDrift: string[] = [];

  for (const name of ORDER) {
    const existing = cases[name] as Dict;
    if (!existing) throw new Error(`corpus is missing case ${name}`);
    const argv = (ARGV_OVERRIDE[name] ?? (existing.argv as string[])).map((arg) =>
      arg.replaceAll("{H}", home),
    );
    const run = await runGoldenCase(argv, home);

    let updated: Dict;
    if (existing.mode === "shape") {
      // Shape cases record `exit_class` (0/1), not the raw exit. Environment
      // dependent classes are exempt; everything else must stay in its class,
      // otherwise this is a behaviour change the corpus cannot absorb.
      if (!ENV_EXIT.has(name) && Math.min(run.exit, 1) !== (existing.exit_class ?? 0)) {
        exitDrift.push(`${name}: exit ${run.exit} (expected class ${existing.exit_class ?? 0})`);
      }
      let stdoutShape: unknown = "not-json";
      try {
        stdoutShape = shape(JSON.parse(run.stdout));
      } catch {}
      updated = { ...existing, stdout_shape: stdoutShape };
    } else if (LOOSE.has(name)) {
      // Help/usage wording is intentionally not byte-compatible with argparse.
      updated = { ...existing, exit: run.exit };
    } else {
      updated = {
        ...existing,
        exit: run.exit,
        stdout: normalizeGolden(run.stdout, home),
        stderr: normalizeGolden(run.stderr, home),
      };
    }
    next[name] = updated;
    if (!same(sortDeep(existing), sortDeep(updated))) changed.push(name);
  }

  const extra = Object.keys(cases).filter((name) => !(name in next));
  if (extra.length > 0) {
    console.error(`corpus contains cases outside ORDER: ${extra.join(", ")}`);
    process.exit(1);
  }

  if (exitDrift.length > 0) {
    console.error(
      "shape-case exit classes drifted; fix the behaviour, --accept cannot absorb this:",
    );
    for (const row of exitDrift) console.error(`  - ${row}`);
    process.exit(1);
  }

  if (changed.length === 0 && extra.length === 0) {
    console.log("golden corpus is current (no changes)");
    return;
  }

  console.log(`golden corpus drift in ${changed.length} case(s):`);
  for (const name of changed) console.log(`  - ${name}`);
  if (!accept) {
    console.log("re-run with --accept after reviewing the expected behaviour change");
    process.exit(1);
  }

  const output = { ...corpus, cases: next };
  writeFileSync(corpusPath, `${JSON.stringify(sortDeep(output), null, 1)}\n`);
  console.log(`accepted ${changed.length} case(s) into ${corpusPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
