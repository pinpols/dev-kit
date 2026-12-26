/**
 * Fixed-corpus performance & cache benchmark.
 *
 * Modes:
 *   --mode ci (or --ci) : engine-independent deterministic CI gate (inventory +
 *                         secrets scan + exact corpus/dedup/alias assertions).
 *                         Never probes or invokes external scan engines.
 *   --mode cache        : deterministic cache lifecycle gate using an in-process
 *                         fake engine (cold fill -> warm hit -> partial
 *                         invalidation), asserting exact engine runs & cache hits.
 *   --mode scan         : real dual-engine cold-fill -> warm-hit observation
 *                         (default when no mode is passed).
 *
 * Usage: bun run scripts/bench.ts [--mode ci|cache|scan] [--skills 85] [--files 85] [--runs 3] [--json] [--ci]
 *
 * Everything runs in a temporary directory with synthetic skill bodies; no user
 * files, config, database or cache are read or written.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scanDirectoryForSecrets } from "../src/adapters/secrets.ts";
import { runAudit, scanOptions } from "../src/modules/skills/audit.ts";
import {
  defaultAdapters,
  type EngineAdapterLike,
  type EngineProbe,
  makeProbe,
} from "../src/modules/skills/engines.ts";
import { AgentRoot } from "../src/modules/skills/inventory.ts";
import { Completeness, type EngineResult, Verdict } from "../src/modules/skills/models.ts";
import { parseCisco } from "../src/modules/skills/parsers.ts";
import { makeProcessResult, type RunFn } from "../src/modules/skills/runner.ts";

type BenchMode = "ci" | "cache" | "scan";

interface Args {
  mode: BenchMode;
  skills: number;
  files: number;
  runs: number;
  json: boolean;
}

/** Engine-independent CI floors, deliberately loose for shared runners. */
const CI_FLOORS = {
  inventory_cold_ms: 5_000,
  inventory_warm_ms: 5_000,
  secrets_ms: 3_000,
};

function parseArgs(argv: string[]): Args {
  const out: Args = { mode: "scan", skills: 85, files: 85, runs: 3, json: false };
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === "--json") out.json = true;
    else if (word === "--ci") out.mode = "ci";
    else if (word === "--mode") {
      const val = argv[++i];
      if (val !== "ci" && val !== "cache" && val !== "scan") {
        throw new Error(`--mode 必须是 ci、cache 或 scan，收到: ${String(val)}`);
      }
      out.mode = val;
    } else if (word === "--skills") out.skills = Number(argv[++i]);
    else if (word === "--files") out.files = Number(argv[++i]);
    else if (word === "--runs") out.runs = Number(argv[++i]);
    else if (word === "-h" || word === "--help") {
      console.log(
        "用法: bun run scripts/bench.ts [--mode ci|cache|scan] [--skills N] [--files N] [--runs N] [--json] [--ci]",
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

function seedSkills(
  root: string,
  count: number,
): { skills: number; unique: number; bucketPaths: Map<number, string[]> } {
  const skillsDir = join(root, "skills");
  mkdirSync(skillsDir, { recursive: true });
  const bucketPaths = new Map<number, string[]>();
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
    const list = bucketPaths.get(bucket) ?? [];
    list.push(skill);
    bucketPaths.set(bucket, list);
  }
  return { skills: count, unique, bucketPaths };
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

class BenchFakeAdapter implements EngineAdapterLike {
  executable = process.execPath;
  readonly engine = "cisco";
  readonly display_name = "Bench fake engine";
  async probe(): Promise<EngineProbe> {
    return makeProbe({
      engine: this.engine,
      display_name: this.display_name,
      executable: process.execPath,
      installed: true,
      version: "bench-1.0.0",
      rules_fingerprint: "bench-rules-1",
    });
  }
  buildArgv(skill: string, artifact: string): string[] {
    return ["bench-fake", skill, artifact];
  }
  cacheArgv(): string[] {
    return ["bench-fake", "--scan"];
  }
  parse(raw: Uint8Array, exitCode: number | null, opts = {}): EngineResult {
    return parseCisco(raw, exitCode, opts);
  }
  describeDepth(): Record<string, unknown> {
    return { synthetic: true };
  }
}

const CLEAN_CISCO_JSON = Buffer.from(
  JSON.stringify({ skill_name: "synthetic", is_safe: true, max_severity: "SAFE", findings: [] }),
  "utf8",
);

interface Check {
  name: string;
  value: unknown;
  limit: unknown;
  ok: boolean;
}

async function runCacheLifecycle(
  root: string,
  skills: { skills: number; unique: number; bucketPaths: Map<number, string[]> },
): Promise<{
  cold_ms: number;
  warm_ms: number;
  partial_ms: number;
  cold_runs: number;
  cold_hits: number;
  warm_runs: number;
  warm_hits: number;
  partial_runs: number;
  partial_hits: number;
  checks: Check[];
}> {
  const runDir = join(root, "cache-run");
  const dbPath = join(root, "cache-bench.db");
  const cacheDir = join(root, "cache-evidence");
  mkdirSync(runDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  let execCount = 0;
  const runFn: RunFn = async (argv) => {
    execCount++;
    const artifact = argv[argv.length - 1] as string;
    mkdirSync(dirname(artifact), { recursive: true });
    writeFileSync(artifact, CLEAN_CISCO_JSON);
    return makeProcessResult({ argv, exit_code: 0, elapsed_ms: 1 });
  };
  const adapters = { cisco: new BenchFakeAdapter() };
  const opts = () =>
    scanOptions({
      output_dir: runDir,
      db_path: dbPath,
      cache_evidence_dir: cacheDir,
      roots: [new AgentRoot("bench", join(root, "skills"), "bench")],
      engines: ["cisco"],
      jobs: 4,
      report_formats: [],
      no_open: true,
      no_cache: false,
      refresh: false,
    });

  // 1. Cold run: empty cache, must execute engine for every unique skill and populate cache.
  execCount = 0;
  const t0 = performance.now();
  const coldRun = await runAudit(opts(), { runFn, adapters });
  const cold_ms = performance.now() - t0;
  const cold_runs = execCount;
  const cold_hits = coldRun.cache_hits;

  // 2. Warm run: unchanged corpus, must hit cache for every unique skill (0 engine executions).
  execCount = 0;
  const t1 = performance.now();
  const warmRun = await runAudit(opts(), { runFn, adapters });
  const warm_ms = performance.now() - t1;
  const warm_runs = execCount;
  const warm_hits = warmRun.cache_hits;

  // 3. Partial invalidation: mutate bucket 0 across all its copies -> exactly 1 miss, unique-1 hits.
  const bucket0 = skills.bucketPaths.get(0) ?? [];
  for (const dir of bucket0) {
    writeFileSync(join(dir, "notes.txt"), "body 0 mutated\n");
  }
  execCount = 0;
  const t2 = performance.now();
  const partialRun = await runAudit(opts(), { runFn, adapters });
  const partial_ms = performance.now() - t2;
  const partial_runs = execCount;
  const partial_hits = partialRun.cache_hits;

  const expectedMiss = skills.unique > 0 ? 1 : 0;
  const expectedHit = Math.max(0, skills.unique - expectedMiss);
  const allComplete =
    coldRun.skills.every(
      (s) => s.verdict === Verdict.NO_RISK_REPORTED && s.completeness === Completeness.COMPLETE,
    ) &&
    warmRun.skills.every(
      (s) => s.verdict === Verdict.NO_RISK_REPORTED && s.completeness === Completeness.COMPLETE,
    ) &&
    partialRun.skills.every(
      (s) => s.verdict === Verdict.NO_RISK_REPORTED && s.completeness === Completeness.COMPLETE,
    );

  const checks: Check[] = [
    {
      name: "cold_engine_runs",
      value: cold_runs,
      limit: skills.unique,
      ok: cold_runs === skills.unique,
    },
    { name: "cold_cache_hits", value: cold_hits, limit: 0, ok: cold_hits === 0 },
    { name: "warm_engine_runs", value: warm_runs, limit: 0, ok: warm_runs === 0 },
    {
      name: "warm_cache_hits",
      value: warm_hits,
      limit: skills.unique,
      ok: warm_hits === skills.unique,
    },
    {
      name: "partial_invalidation_runs",
      value: partial_runs,
      limit: expectedMiss,
      ok: partial_runs === expectedMiss,
    },
    {
      name: "partial_invalidation_hits",
      value: partial_hits,
      limit: expectedHit,
      ok: partial_hits === expectedHit,
    },
    { name: "all_runs_complete", value: allComplete, limit: true, ok: allComplete },
  ];

  return {
    cold_ms,
    warm_ms,
    partial_ms,
    cold_runs,
    cold_hits,
    warm_runs,
    warm_hits,
    partial_runs,
    partial_hits,
    checks,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  const root = mkdtempSync(join(tmpdir(), "devkit-bench-"));
  try {
    const skills = seedSkills(root, args.skills);
    const secretCorpus = seedSecretFiles(root, args.files);
    const runDir = join(root, "run");
    const dbPath = join(root, "bench.db");
    const cacheDir = join(root, "cache");
    mkdirSync(runDir, { recursive: true });
    mkdirSync(cacheDir, { recursive: true });

    const base = {
      output_dir: runDir,
      db_path: dbPath,
      cache_evidence_dir: cacheDir,
      roots: [new AgentRoot("bench", join(root, "skills"), "bench")],
      jobs: 4,
      report_formats: [],
      no_open: true,
    };

    // Only probe external engines in `scan` mode; `ci` and `cache` stay 100% engine-independent.
    const engineProbes: Record<string, unknown> = {};
    if (args.mode === "scan") {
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
          engineProbes[name] = {
            installed: false,
            error: String((error as Error)?.message ?? error),
          };
        }
      }
    }

    let lastRun = null as Awaited<ReturnType<typeof runAudit>> | null;
    const inventoryCold = await timeRuns(args.runs, async () => {
      lastRun = await runAudit(scanOptions({ ...base, inventory_only: true, no_cache: true }));
    });
    const inventorySkills = lastRun?.skills.length ?? 0;
    const inventoryAliases =
      lastRun?.skills.reduce((sum, s) => sum + Math.max(1, s.aliases.length), 0) ?? 0;

    const inventoryWarm = await timeRuns(args.runs, async () => {
      lastRun = await runAudit(scanOptions({ ...base, inventory_only: true }));
    });
    const inventoryWarmSkills = lastRun?.skills.length ?? 0;
    const inventoryWarmAliases =
      lastRun?.skills.reduce((sum, s) => sum + Math.max(1, s.aliases.length), 0) ?? 0;

    let secretFindings = 0;
    const secretsMs = await timeRuns(args.runs, async () => {
      secretFindings = scanDirectoryForSecrets(join(root, "secrets")).findings.length;
    });

    // Mode-specific phases:
    // - `scan`: clear cache -> cold fill (no_cache: false) -> warm hit (no_cache: false)
    // - `cache`: deterministic cold fill -> warm hit -> partial invalidation assertions
    let scanCold: number | null = null;
    let scanWarm: number | null = null;
    let scanColdCacheHits = 0;
    let scanWarmCacheHits = 0;

    if (args.mode === "scan") {
      const scanDb = join(root, "scan.db");
      const scanCacheDir = join(root, "scan-cache");
      mkdirSync(scanCacheDir, { recursive: true });
      const scanBase = { ...base, db_path: scanDb, cache_evidence_dir: scanCacheDir };
      // First pass populates cache (no_cache: false on clean DB/cache); second pass measures warm hits.
      const tCold = performance.now();
      const coldAudit = await runAudit(
        scanOptions({ ...scanBase, no_cache: false, refresh: false }),
      );
      scanCold = performance.now() - tCold;
      scanColdCacheHits = coldAudit.cache_hits;

      scanWarm = await timeRuns(args.runs, async () => {
        lastRun = await runAudit(scanOptions({ ...scanBase, no_cache: false, refresh: false }));
      });
      scanWarmCacheHits = lastRun?.cache_hits ?? 0;
    }

    const cacheBench = args.mode === "cache" ? await runCacheLifecycle(root, skills) : null;

    const dedupExact =
      inventorySkills === skills.unique &&
      inventoryWarmSkills === skills.unique &&
      inventoryAliases === skills.skills &&
      inventoryWarmAliases === skills.skills;
    const consistent = dedupExact && secretFindings === secretCorpus.matches;

    const checks: Check[] = [];
    if (args.mode === "ci") {
      checks.push(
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
          name: "inventory_unique_exact",
          value: `${inventorySkills}/${inventoryWarmSkills}`,
          limit: `${skills.unique}/${skills.unique}`,
          ok: inventorySkills === skills.unique && inventoryWarmSkills === skills.unique,
        },
        {
          name: "inventory_aliases_exact",
          value: `${inventoryAliases}/${inventoryWarmAliases}`,
          limit: `${skills.skills}/${skills.skills}`,
          ok: inventoryAliases === skills.skills && inventoryWarmAliases === skills.skills,
        },
        {
          name: "secrets_findings",
          value: secretFindings,
          limit: secretCorpus.matches,
          ok: secretFindings === secretCorpus.matches,
        },
        {
          name: "consistency",
          value: consistent,
          limit: true,
          ok: consistent,
        },
      );
    } else if (args.mode === "cache" && cacheBench) {
      checks.push(...cacheBench.checks);
    }

    const gateEnabled = args.mode === "ci" || args.mode === "cache";
    const gateOk = checks.every((check) => check.ok);

    const usage = process.resourceUsage();
    const result: Record<string, unknown> = {
      schema_version: 2,
      mode: args.mode,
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
        ...(scanCold !== null ? { scan_cold_ms: scanCold, scan_warm_median: scanWarm } : {}),
        ...(cacheBench
          ? {
              cache_cold_ms: cacheBench.cold_ms,
              cache_warm_ms: cacheBench.warm_ms,
              cache_partial_ms: cacheBench.partial_ms,
            }
          : {}),
        secrets_median: secretsMs,
      },
      cache_hits:
        args.mode === "scan"
          ? { scan_cold: scanColdCacheHits, scan_warm: scanWarmCacheHits }
          : cacheBench
            ? {
                cold_runs: cacheBench.cold_runs,
                cold_hits: cacheBench.cold_hits,
                warm_runs: cacheBench.warm_runs,
                warm_hits: cacheBench.warm_hits,
                partial_runs: cacheBench.partial_runs,
                partial_hits: cacheBench.partial_hits,
              }
            : undefined,
      consistency: {
        inventory_skills_cold: inventorySkills,
        inventory_skills_warm: inventoryWarmSkills,
        inventory_unique_expected: skills.unique,
        inventory_aliases_cold: inventoryAliases,
        inventory_aliases_warm: inventoryWarmAliases,
        inventory_aliases_expected: skills.skills,
        secrets_findings: secretFindings,
        secrets_expected: secretCorpus.matches,
        consistent,
      },
      max_rss_kib: usage.maxRSS,
    };

    if (gateEnabled) {
      result.ci_ok = gateOk;
      result.ci_checks = checks;
    }

    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`DevKit fixed-corpus benchmark [mode=${args.mode}]`);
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
      if (scanCold !== null && scanWarm !== null) {
        console.log(`  scan cold/warm: ${scanCold.toFixed(1)} / ${scanWarm.toFixed(1)} ms`);
        console.log(`  cache hits cold/warm: ${scanColdCacheHits} / ${scanWarmCacheHits}`);
      }
      if (cacheBench) {
        console.log(
          `  cache cold/warm/partial: ${cacheBench.cold_ms.toFixed(1)} / ${cacheBench.warm_ms.toFixed(1)} / ${cacheBench.partial_ms.toFixed(1)} ms`,
        );
      }
      console.log(`  secrets scan median: ${secretsMs.toFixed(1)} ms`);
      console.log(
        `  consistency: ${consistent ? "OK" : "MISMATCH"} (unique ${inventorySkills}/${inventoryWarmSkills} exp ${skills.unique}, aliases ${inventoryAliases}/${inventoryWarmAliases} exp ${skills.skills}, findings ${secretFindings}/${secretCorpus.matches})`,
      );
      console.log(`  max RSS observed: ${(usage.maxRSS / 1024).toFixed(1)} MiB`);
      if (gateEnabled) {
        console.log(`  gate checks (${args.mode}):`);
        for (const check of checks) {
          console.log(
            `    ${check.ok ? "OK  " : "FAIL"} ${check.name}: ${String(check.value)} (limit ${String(check.limit)})`,
          );
        }
      }
    }
    if (gateEnabled && !gateOk) process.exit(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
