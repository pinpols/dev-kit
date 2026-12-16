/**
 * Copy-based real-asset rehearsal.
 *
 * Copies a bounded number of skill directories from a source root into a
 * throwaway HOME, then exercises the full lifecycle against the copy:
 *
 *   skills scan --inventory-only
 *   skills scan                  (engines are probed; missing engines are recorded)
 *   skills isolate plan/apply/restore
 *
 * No real asset is modified: every command runs with HOME/DEVKIT_HOME pointing
 * at a temporary directory and `--extra` pointing at the copied root. Timing,
 * exit codes, missing engines and verification results are printed as JSON so a
 * recurring run can be compared over time.
 *
 * Copy policy:
 *   - A top-level entry of --source is one skill. It may itself be a symlink to
 *     a skill directory elsewhere (the cc-switch layout); it is resolved once
 *     and that canonical directory becomes the skill root.
 *   - Symlinks inside a skill are never dereferenced. They must be relative and
 *     resolve inside the same skill root; absolute links, links escaping the
 *     root and unsupported entries are refused, and the whole skill is left out
 *     instead of being copied partially.
 *   - A skill whose copy fails anywhere is removed and reported, so `ok` and
 *     the exit code never claim a complete rehearsal over an incomplete copy.
 *
 * Usage:
 *   bun run scripts/rehearse-assets.ts [--source DIR] [--limit N] [--json]
 *
 * Exit codes: 0 rehearsal completed and verified; 1 any copy or lifecycle step
 * failed; 2 invalid arguments or source directory.
 */
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";

interface Args {
  source: string;
  limit: number;
  json: boolean;
  help: boolean;
}

type Step = {
  name: string;
  ms: number;
  exit: number;
  status: "ok" | "warn" | "failed";
  detail?: unknown;
};

export interface CopyFailure {
  skill: string;
  /** Path relative to the skill root; empty means the skill as a whole. */
  path: string;
  reason: string;
}

export interface CopyResult {
  requested: string[];
  copied: string[];
  failures: CopyFailure[];
  /** True only when every requested skill was copied in full. */
  complete: boolean;
}

export interface RehearsalResult {
  schema_version: 2;
  source: string;
  copy: {
    requested: number;
    copied: number;
    failed: number;
    complete: boolean;
    failures: CopyFailure[];
  };
  temp_home: string;
  /** True when the temp tree was kept for inspection (failed runs only). */
  retained: boolean;
  steps: Step[];
  error?: string;
  cleanup_error?: string;
  ok: boolean;
}

class UsageError extends Error {}

function usage(): string {
  return "用法: bun run scripts/rehearse-assets.ts [--source DIR] [--limit N] [--json]";
}

export function parseArgs(argv: string[]): Args {
  const out: Args = {
    source: process.env.DEVKIT_REHEARSAL_SOURCE || join(homedir(), ".claude", "skills"),
    limit: 5,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === "--json") out.json = true;
    else if (word === "--source") out.source = argv[++i] ?? "";
    else if (word === "--limit") out.limit = Number(argv[++i]);
    else if (word === "-h" || word === "--help") out.help = true;
    else throw new UsageError(`未知参数: ${word}`);
  }
  if (!out.source) throw new UsageError("--source 不能为空");
  if (!Number.isInteger(out.limit) || out.limit < 1) {
    throw new UsageError("--limit 必须是正整数");
  }
  return out;
}

async function runCli(
  argv: string[],
  env: Record<string, string>,
  cwd: string,
): Promise<{ exit: number; stdout: string; stderr: string; ms: number }> {
  const started = performance.now();
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), ...argv], {
    cwd,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exit: await proc.exited, stdout, stderr, ms: performance.now() - started };
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function describeError(error: unknown): string {
  return String((error as Error)?.message ?? error);
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Why a symlink inside a skill must not be copied. `linkPath` is the symlink in
 * the source tree, `root` its canonical skill root.
 */
function symlinkProblem(root: string, linkPath: string, target: string): string | null {
  // Windows stores the link target with `\`; report one canonical separator so
  // the evidence string does not depend on the platform.
  const shown = process.platform === "win32" ? target.replaceAll("\\", "/") : target;
  if (isAbsolute(target)) return `absolute symlink target: ${shown}`;
  const resolved = resolve(dirname(linkPath), target);
  // Literal check first so dangling links that point outside are caught too.
  if (!isInside(root, resolved)) return `symlink escapes skill root: ${shown}`;
  try {
    const canonical = realpathSync(resolved);
    if (!isInside(root, canonical)) return `symlink escapes skill root: ${shown}`;
  } catch {
    // Dangling link that stays inside the root: copied as-is, it reads nothing.
  }
  return null;
}

function copyTree(
  skillRoot: string,
  from: string,
  to: string,
  prefix: string,
  failures: Array<{ path: string; reason: string }>,
): void {
  for (const name of readdirSync(from).sort()) {
    const src = join(from, name);
    const dest = join(to, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    try {
      const stats = lstatSync(src);
      if (stats.isSymbolicLink()) {
        const target = readlinkSync(src);
        const problem = symlinkProblem(skillRoot, src, target);
        if (problem) {
          failures.push({ path: rel, reason: problem });
          continue;
        }
        try {
          symlinkSync(target, dest);
        } catch (err) {
          if (process.platform === "win32" && (err as NodeJS.ErrnoException)?.code === "EPERM") {
            failures.push({
              path: rel,
              reason: "symlink creation denied on Windows (enable Developer Mode or run elevated)",
            });
            continue;
          }
          throw err;
        }
      } else if (stats.isDirectory()) {
        mkdirSync(dest, { recursive: true });
        copyTree(skillRoot, src, dest, rel, failures);
      } else if (stats.isFile()) {
        copyFileSync(src, dest);
      } else {
        failures.push({ path: rel, reason: "unsupported file type" });
      }
    } catch (error) {
      failures.push({ path: rel, reason: describeError(error) });
    }
  }
}

/** Copies one skill; on any failure the partial copy is removed and reported. */
function copySkill(
  skillRoot: string,
  destination: string,
): Array<{ path: string; reason: string }> {
  const failures: Array<{ path: string; reason: string }> = [];
  try {
    mkdirSync(destination, { recursive: true });
    copyTree(skillRoot, skillRoot, destination, "", failures);
  } catch (error) {
    failures.push({ path: "", reason: describeError(error) });
  }
  if (failures.length > 0) rmSync(destination, { recursive: true, force: true });
  return failures;
}

export function listSkillNames(source: string, limit: number): string[] {
  return readdirSync(source)
    .filter((name) => {
      try {
        return statSync(join(source, name)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort()
    .slice(0, limit);
}

function resolveSkillRoot(source: string, name: string): { root: string } | { reason: string } {
  try {
    const root = realpathSync(join(source, name));
    if (!statSync(root).isDirectory()) {
      return { reason: "top-level entry does not resolve to a directory" };
    }
    return { root };
  } catch (error) {
    return { reason: `unresolvable skill directory: ${describeError(error)}` };
  }
}

export function copySkills(source: string, destination: string, limit: number): CopyResult {
  const requested = listSkillNames(source, limit);
  mkdirSync(destination, { recursive: true });
  const copied: string[] = [];
  const failures: CopyFailure[] = [];
  for (const name of requested) {
    const resolved = resolveSkillRoot(source, name);
    if ("reason" in resolved) {
      failures.push({ skill: name, path: "", reason: resolved.reason });
      continue;
    }
    const entryFailures = copySkill(resolved.root, join(destination, name));
    if (entryFailures.length > 0) {
      for (const failure of entryFailures) failures.push({ skill: name, ...failure });
      continue;
    }
    copied.push(join(destination, name));
  }
  return { requested, copied, failures, complete: failures.length === 0 && copied.length > 0 };
}

/** Validates the source before any temp directory is created. */
export function checkSource(source: string): { path: string } | { error: string } {
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(source);
  } catch {
    return { error: `源目录不存在或不可访问: ${source}` };
  }
  if (!stats.isDirectory()) return { error: `源路径不是目录: ${source}` };
  try {
    readdirSync(source);
  } catch (error) {
    return { error: `源目录不可读取: ${source} (${describeError(error)})` };
  }
  try {
    return { path: realpathSync(source) };
  } catch (error) {
    return { error: `源目录不可解析: ${source} (${describeError(error)})` };
  }
}

function statExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function printResult(result: RehearsalResult): void {
  console.log("Asset rehearsal (copy only; no source asset is modified)");
  console.log(
    `  source: ${result.source} · requested ${result.copy.requested} · copied ${result.copy.copied} · failed ${result.copy.failed} · complete ${result.copy.complete ? "yes" : "no"}`,
  );
  for (const step of result.steps) {
    console.log(
      `  ${step.status.padEnd(6)} ${step.name.padEnd(16)} ${step.ms.toFixed(1).padStart(8)} ms  exit ${step.exit}`,
    );
  }
  for (const failure of result.copy.failures) {
    const where = failure.path ? `${failure.skill}/${failure.path}` : failure.skill;
    console.log(`  copy failure: ${where}: ${failure.reason}`);
  }
  if (result.error) console.log(`  error: ${result.error}`);
  if (result.cleanup_error) console.log(`  cleanup error: ${result.cleanup_error}`);
  console.log(`  temp HOME: ${result.temp_home}`);
  console.log(
    result.retained
      ? `  临时目录已保留供检查；清理: rm -rf ${result.temp_home}`
      : "  临时目录已删除",
  );
  console.log(`  result: ${result.ok ? "OK" : "FAILED"}`);
}

async function run(args: Args): Promise<number> {
  const checked = checkSource(args.source);
  if ("error" in checked) {
    console.error(checked.error);
    return 2;
  }
  const source = checked.path;

  const root = realpathSync(mkdtempSync(join(tmpdir(), "devkit-rehearsal-")));
  const home = join(root, "home");
  const workspace = join(home, "rehearsal-skills");
  const dbPath = join(home, "rehearsal.db");
  const reports = join(home, "reports");
  const quarantine = join(home, "quarantine");
  mkdirSync(home, { recursive: true });
  mkdirSync(reports, { recursive: true });
  mkdirSync(quarantine, { recursive: true });

  const steps: Step[] = [];
  const env = {
    HOME: home,
    // os.homedir() reads USERPROFILE on Windows, so isolation needs both.
    USERPROFILE: home,
    DEVKIT_HOME: home,
    DEVKIT_BASIC: "1",
    CI: "1",
    NO_COLOR: "1",
    TERM: "dumb",
  };
  const common = ["--db-path", dbPath, "--output-dir", reports, "--extra", workspace, "--no-open"];

  let copy: CopyResult = { requested: [], copied: [], failures: [], complete: false };
  let error: string | undefined;
  let ok = true;
  try {
    const copyStarted = performance.now();
    copy = copySkills(source, workspace, args.limit);
    steps.push({
      name: "copy",
      ms: performance.now() - copyStarted,
      exit: copy.complete ? 0 : 1,
      status: copy.complete ? "ok" : "failed",
      detail: {
        requested: copy.requested.length,
        copied: copy.copied.length,
        failed: copy.failures.length,
        failures: copy.failures,
      },
    });
    if (!copy.complete) ok = false;
    if (copy.copied.length === 0)
      throw new Error(`no skill directory could be copied from ${source}`);

    const inventory = await runCli(
      ["skills", "scan", "--inventory-only", "--json", ...common],
      env,
      home,
    );
    const inventoryJson = parseJson(inventory.stdout);
    const inventoryOk = inventory.exit === 0 && Array.isArray(inventoryJson?.skills);
    steps.push({
      name: "inventory",
      ms: inventory.ms,
      exit: inventory.exit,
      status: inventoryOk ? "ok" : "failed",
      detail: { skills: inventoryJson?.skills?.length ?? 0 },
    });
    if (!inventoryOk) ok = false;

    const scan = await runCli(
      ["skills", "scan", "--json", "--jobs", "2", "--timeout", "10", ...common],
      env,
      home,
    );
    const scanJson = parseJson(scan.stdout);
    // Missing engines legitimately produce an incomplete (3) run; record it
    // instead of hiding it. 0/1/3 all mean the scan pipeline completed.
    const scanOk = [0, 1, 3].includes(scan.exit) && scanJson !== null;
    steps.push({
      name: "scan",
      ms: scan.ms,
      exit: scan.exit,
      status: scanOk ? (scan.exit === 3 ? "warn" : "ok") : "failed",
      detail: {
        interrupted: scanJson?.interrupted,
        engines: scanJson?.engine_versions ?? {},
        summary: scanJson?.summary,
      },
    });
    if (!scanOk) ok = false;

    const skills = (inventoryJson?.skills ?? []) as Array<{ asset_id: string; path: string }>;
    const target = skills.find((skill) => copy.copied.includes(skill.path)) ?? skills[0];
    if (!target) throw new Error("inventory returned no skill to isolate");

    const plan = await runCli(
      [
        "skills",
        "isolate",
        "plan",
        "--asset-id",
        target.asset_id,
        "--reason",
        "asset rehearsal",
        "--operator",
        "rehearsal",
        "--quarantine-dir",
        quarantine,
        "--json",
        "--extra",
        workspace,
        "--db-path",
        dbPath,
      ],
      env,
      home,
    );
    const planJson = parseJson(plan.stdout);
    const planOk = plan.exit === 0 && typeof planJson?.plan_id === "string";
    steps.push({
      name: "isolate_plan",
      ms: plan.ms,
      exit: plan.exit,
      status: planOk ? "ok" : "failed",
      detail: planJson
        ? { plan_id: planJson.plan_id, real_path: planJson.real_path }
        : plan.stderr.trim(),
    });
    if (!planOk) throw new Error("isolation plan failed");

    const expected = String(planJson.expected_hash ?? "");
    const applied = await runCli(
      [
        "skills",
        "isolate",
        "apply",
        "--plan",
        planJson.plan_id,
        "--yes",
        "--json",
        "--db-path",
        dbPath,
      ],
      env,
      home,
    );
    const appliedJson = parseJson(applied.stdout);
    const moved = !statExists(String(planJson.real_path));
    const payloadRoot = String(appliedJson?.quarantine_path ?? "");
    const payload = join(payloadRoot, "payload");
    const applyOk = applied.exit === 0 && moved && payloadRoot !== "" && statExists(payload);
    steps.push({
      name: "isolate_apply",
      ms: applied.ms,
      exit: applied.exit,
      status: applyOk ? "ok" : "failed",
      detail: { moved, quarantine: payloadRoot, payload },
    });
    if (!applyOk) ok = false;

    const restored = await runCli(
      [
        "skills",
        "isolate",
        "restore",
        "--id",
        String(planJson.isolation_id),
        "--yes",
        "--json",
        "--db-path",
        dbPath,
      ],
      env,
      home,
    );
    const restoredJson = parseJson(restored.stdout);
    const restoredPath = String(planJson.real_path);
    const restoredExists = statExists(restoredPath);
    const restoredHash = restoredExists ? (fingerprintTree(restoredPath)[0] ?? "") : "";
    const restoreOk =
      restored.exit === 0 &&
      restoredExists &&
      (expected === "" || restoredHash === expected) &&
      !statExists(payload) &&
      statExists(payloadRoot);
    steps.push({
      name: "isolate_restore",
      ms: restored.ms,
      exit: restored.exit,
      status: restoreOk ? "ok" : "failed",
      detail: {
        restored: restoredExists,
        hash_matches: expected === "" || restoredHash === expected,
        payload_removed: !statExists(payload),
        backup_retained: statExists(payloadRoot),
        record: restoredJson?.status,
      },
    });
    if (!restoreOk) ok = false;
  } catch (caught) {
    error = describeError(caught);
    steps.push({ name: "error", ms: 0, exit: 1, status: "failed", detail: error });
    ok = false;
  }

  let retained = !ok;
  let cleanupError: string | undefined;
  // Keep the temp tree on failure or an early throw for inspection; delete only
  // a fully completed, successful run, and report if the deletion itself fails.
  if (ok) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (caught) {
      retained = true;
      cleanupError = describeError(caught);
    }
  }

  const result: RehearsalResult = {
    schema_version: 2,
    source,
    copy: {
      requested: copy.requested.length,
      copied: copy.copied.length,
      failed: copy.failures.length,
      complete: copy.complete,
      failures: copy.failures,
    },
    temp_home: home,
    retained,
    steps,
    ...(error === undefined ? {} : { error }),
    ...(cleanupError === undefined ? {} : { cleanup_error: cleanupError }),
    ok,
  };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else printResult(result);

  return ok ? 0 : 1;
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(Bun.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`参数错误: ${error.message}`);
      console.error(usage());
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  if (args.help) {
    console.log(usage());
    return;
  }
  process.exitCode = await run(args);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
