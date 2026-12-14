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
 * Usage:
 *   bun run scripts/rehearse-assets.ts [--source DIR] [--limit N] [--json]
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";

interface Args {
  source: string;
  limit: number;
  json: boolean;
}

type Step = {
  name: string;
  ms: number;
  exit: number;
  status: "ok" | "warn" | "failed";
  detail?: unknown;
};

function parseArgs(argv: string[]): Args {
  const out: Args = {
    source: process.env.DEVKIT_REHEARSAL_SOURCE || join(homedir(), ".claude", "skills"),
    limit: 5,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === "--json") out.json = true;
    else if (word === "--source") out.source = argv[++i] ?? "";
    else if (word === "--limit") out.limit = Number(argv[++i]);
    else if (word === "-h" || word === "--help") {
      console.log("用法: bun run scripts/rehearse-assets.ts [--source DIR] [--limit N] [--json]");
      process.exit(0);
    } else {
      console.error(`未知参数: ${word}`);
      process.exit(2);
    }
  }
  if (!out.source) throw new Error("--source 不能为空");
  if (!Number.isInteger(out.limit) || out.limit < 1) throw new Error("--limit 必须是正整数");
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

function copySkills(source: string, destination: string, limit: number): string[] {
  mkdirSync(destination, { recursive: true });
  const names = readdirSync(source)
    .filter((name) => {
      try {
        return statSync(join(source, name)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort()
    .slice(0, limit);
  const copied: string[] = [];
  for (const name of names) {
    try {
      cpSync(join(source, name), join(destination, name), {
        recursive: true,
        dereference: true,
        errorOnExist: false,
      });
      copied.push(join(destination, name));
    } catch (error) {
      console.error(`copy failed for ${name}: ${String((error as Error)?.message ?? error)}`);
    }
  }
  return copied;
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  if (!statExists(args.source)) {
    console.error(`源目录不存在或不可访问: ${args.source}`);
    process.exit(2);
  }
  const source = realpathSync(args.source);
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
    DEVKIT_HOME: home,
    DEVKIT_BASIC: "1",
    CI: "1",
    NO_COLOR: "1",
    TERM: "dumb",
  };
  const common = ["--db-path", dbPath, "--output-dir", reports, "--extra", workspace, "--no-open"];

  let ok = true;
  let completed = false;
  try {
    const copied = copySkills(source, workspace, args.limit);
    if (copied.length === 0) throw new Error(`no skill directories found under ${source}`);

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
    const target = skills.find((skill) => copied.includes(skill.path)) ?? skills[0];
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

    const result = {
      schema_version: 1,
      source,
      copied_skills: copied.length,
      temp_home: home,
      steps,
      ok,
    };
    completed = true;
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log("Asset rehearsal (copy only; no source asset is modified)");
      console.log(`  source: ${source} · copied ${copied.length} skill(s)`);
      for (const step of steps) {
        console.log(
          `  ${step.status.padEnd(6)} ${step.name.padEnd(16)} ${step.ms.toFixed(1).padStart(8)} ms  exit ${step.exit}`,
        );
      }
      console.log(`  temp HOME: ${home}`);
      console.log(`  result: ${ok ? "OK" : "FAILED"}`);
    }
    if (!ok) process.exitCode = 1;
  } finally {
    // Keep the temp tree on failure or an early throw for inspection; delete
    // only a fully completed, successful run.
    if (completed && ok) {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {}
    }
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

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
