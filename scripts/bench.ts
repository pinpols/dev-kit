/**
 * Fixed-corpus performance smoke benchmark (remediation phase 6).
 *
 * Usage: bun run scripts/bench.ts [--skills 85] [--files 85] [--runs 3] [--json] [--ci]
 *
 * `--ci` keeps only the engine-independent checks (inventory + secrets scan)
 * and exits 1 when a generous wall-clock floor, corpus count or consistency
 * check fails. Engine-dependent scan timings are reported but never gated:
 * shared runners may have no scanner installed and that is not a regression.
 *
 * Everything runs in a temporary directory with synthetic skill bodies; no user
 * files, config, database or cache are read or written. This records observed
 * timings for one machine and must not be read as a capacity guarantee.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { scanDirectoryForSecrets } from "../src/adapters/secrets.ts";
import { runAudit, scanOptions } from "../src/modules/skills/audit.ts";
import { defaultAdapters } from "../src/modules/skills/engines.ts";
import { AgentRoot } from "../src/modules/skills/inventory.ts";

interface Args {
  skills: number;
  files: number;
  runs: number;
  json: boolean;
  ci: boolean;
}

/** Engine-independent CI floors, deliberately loose for shared runners. */
const CI_FLOORS = {
  inventory_cold_ms: 5_000,
  inventory_warm_ms: 5_000,
  secrets_ms: 3_000,
};

function parseArgs(argv: string[]): Args {
  const out: Args = { skills: 85, files: 85, runs: 3, json: false, ci: false };
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === "--json") out.json = true;
    else if (word === "--ci") out.ci = true;
    else if (word === "--skills") out.skills = Number(argv[++i]);
    else if (word === "--files") out.files = Number(argv[++i]);
    else if (word === "--runs") out.runs = Number(argv[++i]);
    else if (word === "-h" || word === "--help") {
      console.log(
        "用法: bun run scripts/bench.ts [--skills N] [--files N] [--runs N] [--json] [--ci]",
      );
      process.exit(0);
    } else {
      console.error(`未知参数: ${word}`);
      process.exit(2);
    }
  }
  if (!Number.isInteger(out.skills) || out.skills < 0) throw new Error("--skills 必须是非负整数");
  if (!Number.isInteger(out.files) || out.files < 0) throw new Error("--files 必须是非负整数");
  if (!Number.isInteger(out.runs) || out.runs < 1) throw new Error("--runs 必须是正整数");
  return out;
}

const UNIQUE_BODIES = 10;

function seedSkills(root: string, count: number): { skills: number; unique: number } {
  const skillsDir = join(root, "skills");
  mkdirSync(skillsDir, { recursive: true });
  let unique = 0;
  for (let i = 0; i < count; i++) {
    const bucket = i % UNIQUE_BODIES;
    if (i < UNIQUE_BODIES) unique++;
    const skill = join(skillsDir, `skill-${String(i).padStart(5, "0")}`);
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      `---\nname: skill-${bucket}\nlicense: MIT\n---\n\n# Synthetic skill ${bucket}\n\nFixed body ${bucket}.\n`,
    );
    writeFileSync(join(skill, "notes.txt"), `body ${bucket}\n`);
  }
  return { skills: count, unique };
}

function seedSecretFiles(root: string, count: number): { files: number; matches: number } {
  const dir = join(root, "secrets");
  mkdirSync(dir, { recursive: true });
  let matches = 0;
  for (let i = 0; i < count; i++) {
    const body =
      i % 10 === 0
        ? `token=sk-${String(i).padStart(24, "0")}\n`
        : `plain configuration value ${i}\n`;
    if (i % 10 === 0) matches++;
    writeFileSync(join(dir, `file-${String(i).padStart(5, "0")}.txt`), body);
  }
  return { files: count, matches };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function timeRuns(runs: number, fn: () => Promise<void>): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  return median(samples);
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  const root = mkdtempSync(join(tmpdir(), "devkit-bench-"));
  const skills = seedSkills(root, args.skills);
  const secretCorpus = seedSecretFiles(root, args.files);
  const runDir = join(root, "run");
  const dbPath = join(root, "bench.db");
  const cacheDir = join(root, "cache");
  mkdirSync(runDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  const engineProbes: Record<string, unknown> = {};
  for (const [name, adapter] of Object.entries(defaultAdapters())) {
    try {
      const probe = await adapter.probe();
      engineProbes[name] = {
        installed: probe.installed,
        version: probe.version,
        rules_fingerprint: probe.rules_fingerprint,
        error: probe.error || undefined,
      };
    } catch (error) {
      engineProbes[name] = { installed: false, error: String((error as Error)?.message ?? error) };
    }
  }

  let lastRun = null as Awaited<ReturnType<typeof runAudit>> | null;
  const base = {
    output_dir: runDir,
    db_path: dbPath,
    cache_evidence_dir: cacheDir,
    roots: [new AgentRoot("bench", join(root, "skills"), "bench")],
    jobs: 4,
    report_formats: [],
    no_open: true,
  };

  const inventoryCold = await timeRuns(args.runs, async () => {
    lastRun = await runAudit(scanOptions({ ...base, inventory_only: true, no_cache: true }));
  });
  const inventorySkills = lastRun?.skills.length ?? 0;
  const inventoryWarm = await timeRuns(args.runs, async () => {
    lastRun = await runAudit(scanOptions({ ...base, inventory_only: true }));
  });
  const inventoryWarmSkills = lastRun?.skills.length ?? 0;

  const scanCold = await timeRuns(args.runs, async () => {
    lastRun = await runAudit(scanOptions({ ...base, no_cache: true }));
  });
  const scanColdCacheHits = lastRun?.cache_hits ?? 0;
  const scanWarm = await timeRuns(args.runs, async () => {
    lastRun = await runAudit(scanOptions({ ...base, no_cache: false, refresh: false }));
  });
  const scanWarmCacheHits = lastRun?.cache_hits ?? 0;

  let secretFindings = 0;
  const secretsMs = await timeRuns(args.runs, async () => {
    secretFindings = scanDirectoryForSecrets(join(root, "secrets")).findings.length;
  });

  const usage = process.resourceUsage();
  const result = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    bun: Bun.version,
    hostname: process.env.HOSTNAME ?? undefined,
    home: homedir() ? "<home>" : undefined,
    corpus: {
      skills: skills.skills,
      unique_skill_bodies: skills.unique,
      secret_files: secretCorpus.files,
      expected_secret_matches: secretCorpus.matches,
    },
    engines: engineProbes,
    runs: args.runs,
    concurrency: base.jobs,
    ms: {
      inventory_cold_median: inventoryCold,
      inventory_warm_median: inventoryWarm,
      scan_cold_median: scanCold,
      scan_warm_median: scanWarm,
      secrets_median: secretsMs,
    },
    cache_hits: {
      scan_cold: scanColdCacheHits,
      scan_warm: scanWarmCacheHits,
    },
    consistency: {
      inventory_skills_cold: inventorySkills,
      inventory_skills_warm: inventoryWarmSkills,
      secrets_findings: secretFindings,
      secrets_expected: secretCorpus.matches,
      consistent:
        inventorySkills === inventoryWarmSkills && secretFindings === secretCorpus.matches,
    },
    max_rss_kib: usage.maxRSS,
  };

  const checks = args.ci
    ? [
        {
          name: "inventory_cold_ms",
          value: inventoryCold,
          limit: CI_FLOORS.inventory_cold_ms,
          ok: inventoryCold <= CI_FLOORS.inventory_cold_ms,
        },
        {
          name: "inventory_warm_ms",
          value: inventoryWarm,
          limit: CI_FLOORS.inventory_warm_ms,
          ok: inventoryWarm <= CI_FLOORS.inventory_warm_ms,
        },
        {
          name: "secrets_ms",
          value: secretsMs,
          limit: CI_FLOORS.secrets_ms,
          ok: secretsMs <= CI_FLOORS.secrets_ms,
        },
        {
          name: "inventory_skills_stable",
          value: `${inventorySkills}/${inventoryWarmSkills}`,
          limit: "cold == warm, > 0",
          ok: inventorySkills === inventoryWarmSkills && inventorySkills > 0,
        },
        {
          name: "secrets_findings",
          value: secretFindings,
          limit: secretCorpus.matches,
          ok: secretFindings === secretCorpus.matches,
        },
        {
          name: "consistency",
          value: result.consistency.consistent,
          limit: true,
          ok: result.consistency.consistent,
        },
      ]
    : [];
  const ciOk = checks.every((check) => check.ok);
  if (args.ci) {
    (result as Record<string, unknown>).ci_ok = ciOk;
    (result as Record<string, unknown>).ci_checks = checks;
  }

  rmSync(root, { recursive: true, force: true });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log("DevKit fixed-corpus benchmark (observed, not a capacity promise)");
    console.log(`  platform: ${result.platform} · bun ${result.bun} · runs ${result.runs}`);
    console.log(
      `  corpus: ${skills.skills} skills (${skills.unique} unique bodies), ${secretCorpus.files} secret files (${secretCorpus.matches} matches)`,
    );
    for (const [name, probe] of Object.entries(engineProbes)) {
      const p = probe as { installed: boolean; version?: string; error?: string };
      console.log(
        `  engine ${name}: ${p.installed ? `installed ${p.version ?? "UNKNOWN"}` : `MISSING_ENGINE${p.error ? ` (${p.error})` : ""}`}`,
      );
    }
    console.log(
      `  inventory cold/warm median: ${inventoryCold.toFixed(1)} / ${inventoryWarm.toFixed(1)} ms`,
    );
    console.log(`  scan cold/warm median: ${scanCold.toFixed(1)} / ${scanWarm.toFixed(1)} ms`);
    console.log(`  cache hits cold/warm: ${scanColdCacheHits} / ${scanWarmCacheHits}`);
    console.log(`  secrets scan median: ${secretsMs.toFixed(1)} ms`);
    console.log(
      `  consistency: ${result.consistency.consistent ? "OK" : "MISMATCH"} (skills ${inventorySkills}/${inventoryWarmSkills}, findings ${secretFindings}/${secretCorpus.matches})`,
    );
    console.log(`  max RSS observed: ${(usage.maxRSS / 1024).toFixed(1)} MiB`);
    if (args.ci) {
      console.log("  CI checks (engine-independent):");
      for (const check of checks) {
        console.log(
          `    ${check.ok ? "OK  " : "FAIL"} ${check.name}: ${String(check.value)} (limit ${String(check.limit)})`,
        );
      }
    }
  }
  if (args.ci && !ciOk) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
