import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { isolateRestoreCommand, quoteShellArg } from "../src/commands/skills-common.ts";
import { Database, DatabaseError, openDatabase } from "../src/core/db.ts";
import { runAudit, scanOptions } from "../src/modules/skills/audit.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { applyPlan, createPlan } from "../src/modules/skills/isolation.ts";
import type { ScanStageState } from "../src/ui/scan-stage.ts";
import { TerminalProgress } from "../src/ui/skills-terminal.ts";
import { isolatedHome, posixModes } from "./helpers/platform.ts";
import { makeSkillTree } from "./skills-helpers.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTmp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
}

function seedAsset(db: Database, assetId: string, skill: string, sources: [string, string][]) {
  const [digest, status] = fingerprintTree(skill);
  db.run(
    "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash, fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
    [assetId, skill, "demo", digest, status, "VERIFIED_LOCAL", "now"],
  );
  for (const [agent, alias] of sources) {
    db.run(
      "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
      [assetId, agent, alias, "用户目录候选", "now"],
    );
  }
}

async function cli(argv: string[], home: string) {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), ...argv], {
    env: isolatedHome(home, { PATH: "/usr/bin:/bin", TERM: "dumb" }),
    cwd: home,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, stdout, stderr };
}

describe("Round-8 review fixes (P1-01, P2-01..P2-03)", () => {
  test("P1-01: symlink retargeted after planning is rejected before confirm and during apply", async () => {
    const reg = buildRegistry();
    const dir = makeTmp("devkit-r8-drift-");
    const assetsRoot = join(dir, "assets");
    const aliasRoot = join(dir, "agents");
    const otherRoot = join(dir, "other");
    const realSkill = makeSkillTree(assetsRoot, "demo");
    const otherSkill = makeSkillTree(otherRoot, "other-demo");
    mkdirSync(aliasRoot, { recursive: true });
    const aliasA = join(aliasRoot, "a-demo");
    const aliasB = join(aliasRoot, "b-demo");
    symlinkSync(realSkill, aliasA);
    symlinkSync(realSkill, aliasB);

    const dbPath = join(dir, "devkit.db");
    const db = openDatabase(dbPath)!;
    seedAsset(db, "asset-drift", realSkill, [
      ["A", aliasA],
      ["B", aliasB],
    ]);
    const plan = createPlan(db, {
      asset_id: "asset-drift",
      reason: "symlink drift",
      operator: "tester",
      roots: [assetsRoot, aliasRoot],
      quarantine_root: join(dir, "quarantine"),
      plans_dir: join(dir, "plans"),
    });
    db.close();
    const planFile = join(dir, "plans", `${plan.plan_id}.json`);

    rmSync(aliasB);
    symlinkSync(otherSkill, aliasB);

    let confirmCalls = 0;
    const res = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", planFile, "--db-path", dbPath, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: () => {
          confirmCalls++;
          return true;
        },
      },
    );
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("re-scan and regenerate the plan");
    expect(confirmCalls).toBe(0);
    expect(existsSync(realSkill)).toBe(true);

    const writer = openDatabase(dbPath)!;
    try {
      expect(() => applyPlan(writer, planFile)).toThrow(/re-scan and regenerate the plan/);
    } finally {
      writer.close();
    }
    expect(existsSync(realSkill)).toBe(true);
    expect(existsSync(join(dir, "quarantine", plan.isolation_id))).toBe(false);
  });

  test("P2-01: checkpointed standalone .db works read-only via immutable fallback without sidecar creation", async () => {
    const dir = makeTmp("devkit-r8-wal-");
    const assetsRoot = join(dir, "assets");
    const realSkill = makeSkillTree(assetsRoot, "demo");
    const originalDb = join(dir, "original.db");
    const db = openDatabase(originalDb)!;
    seedAsset(db, "asset-wal", realSkill, [["A", realSkill]]);
    const plan = createPlan(db, {
      asset_id: "asset-wal",
      reason: "wal test",
      operator: "tester",
      roots: [assetsRoot],
      quarantine_root: join(dir, "quarantine"),
      plans_dir: join(dir, "plans"),
    });
    db.close();
    const planFile = join(dir, "plans", `${plan.plan_id}.json`);

    const copyDir = join(dir, "restored db");
    mkdirSync(copyDir, { recursive: true });
    const copyDb = join(copyDir, "standalone db.db");
    copyFileSync(originalDb, copyDb);
    expect(readdirSync(copyDir)).toEqual(["standalone db.db"]);

    const readonly = Database.openReadonly(copyDb);
    try {
      const row = readonly.get<{ status: string }>(
        "SELECT status FROM isolation_records WHERE plan_id = ?",
        [plan.plan_id],
      );
      expect(row?.status).toBe("PLANNED");
    } finally {
      readonly.close();
    }
    expect(readdirSync(copyDir)).toEqual(["standalone db.db"]);

    const reg = buildRegistry();
    let capturedRollback = "";
    let confirmCalls = 0;
    const res = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", planFile, "--db-path", copyDb, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: (_op, desc) => {
          confirmCalls++;
          capturedRollback = desc?.rollback ?? "";
          return false;
        },
      },
    );
    expect(confirmCalls).toBe(1);
    expect(res.code).toBe(2);
    expect(capturedRollback).toContain(`--db-path ${quoteShellArg(copyDb)}`);
    expect(readdirSync(copyDir)).toEqual(["standalone db.db"]);
  });

  test("P2-01: corrupt, permission-denied and unavailable-WAL databases are distinguished", () => {
    const dir = makeTmp("devkit-r8-dberr-");

    const corruptPath = join(dir, "corrupt.db");
    writeFileSync(corruptPath, "not a database at all");
    let corruptError: unknown;
    try {
      Database.openReadonly(corruptPath);
    } catch (e) {
      corruptError = e;
    }
    expect(corruptError).toBeInstanceOf(DatabaseError);
    expect((corruptError as DatabaseError).reason).toBe("corrupt");
    expect((corruptError as DatabaseError).message).toContain("corrupted");

    if (posixModes && process.getuid?.() !== 0) {
      const permPath = join(dir, "perm.db");
      const seed = new Database(permPath).open();
      seed.close();
      chmodSync(permPath, 0o000);
      let permError: unknown;
      try {
        Database.openReadonly(permPath);
      } catch (e) {
        permError = e;
      } finally {
        chmodSync(permPath, 0o600);
      }
      expect(permError).toBeInstanceOf(DatabaseError);
      expect((permError as DatabaseError).reason).toBe("permission");
      expect((permError as DatabaseError).message).toContain("permission denied");

      const srcDir = join(dir, "wal-src");
      const targetDir = join(dir, "wal-target");
      mkdirSync(srcDir, { recursive: true });
      mkdirSync(targetDir, { recursive: true });
      const srcPath = join(srcDir, "source.db");
      const writer = openDatabase(srcPath)!;
      writer.exec(
        "CREATE TABLE IF NOT EXISTS wal_probe(x TEXT); INSERT INTO wal_probe VALUES('live');",
      );
      expect(statSync(`${srcPath}-wal`).size).toBeGreaterThan(0);
      const targetPath = join(targetDir, "only.db");
      copyFileSync(srcPath, targetPath);
      copyFileSync(`${srcPath}-wal`, `${targetPath}-wal`);

      // Writable directory but missing -shm: a strict read-only preflight must
      // refuse instead of letting SQLite silently create the sidecar file.
      let writableWalError: unknown;
      try {
        Database.openReadonly(targetPath);
      } catch (e) {
        writableWalError = e;
      }
      expect(writableWalError).toBeInstanceOf(DatabaseError);
      expect((writableWalError as DatabaseError).reason).toBe("wal_unavailable");
      expect((writableWalError as DatabaseError).message).toContain("WAL auxiliary files");
      expect(readdirSync(targetDir).sort()).toEqual(["only.db", "only.db-wal"]);

      chmodSync(targetDir, 0o500);
      let walError: unknown;
      try {
        Database.openReadonly(targetPath);
      } catch (e) {
        walError = e;
      } finally {
        chmodSync(targetDir, 0o700);
        writer.close();
      }
      expect(walError).toBeInstanceOf(DatabaseError);
      expect((walError as DatabaseError).reason).toBe("wal_unavailable");
      expect((walError as DatabaseError).message).toContain("WAL auxiliary files");
      expect(readdirSync(targetDir).sort()).toEqual(["only.db", "only.db-wal"]);
    }

    // A schema mismatch in a checkpointed WAL database must keep its real
    // reason/message instead of being mislabeled as missing WAL files.
    const schemaDbPath = join(dir, "schema-src.db");
    const schemaWriter = openDatabase(schemaDbPath)!;
    schemaWriter.run("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 1");
    schemaWriter.close();
    const schemaCopyDir = join(dir, "schema-copy");
    mkdirSync(schemaCopyDir, { recursive: true });
    const schemaCopy = join(schemaCopyDir, "schema.db");
    copyFileSync(schemaDbPath, schemaCopy);
    let schemaError: unknown;
    try {
      Database.openReadonly(schemaCopy);
    } catch (e) {
      schemaError = e;
    }
    expect(schemaError).toBeInstanceOf(DatabaseError);
    expect((schemaError as DatabaseError).reason).toBe("schema");
    expect((schemaError as DatabaseError).message).toContain("snapshot migration mismatch");
  });

  test("P2-02: zero-task scan marks scan skipped and uses selected engine label", async () => {
    const snapshots: ScanStageState[][] = [];
    const progress = new TerminalProgress(() => {}, {
      plain: true,
      quiet: true,
      onStages: (stages) => snapshots.push(stages),
    });
    progress.call("start", { skills: 0, total_tasks: 0, engines: { cisco: "1.0.0" } });
    progress.call("finish", {});
    const directFinal = snapshots.at(-1)!;
    const directScan = directFinal.find((s) => s.id === "scan")!;
    expect(directScan.status).toBe("skipped");
    expect(directScan.label).toContain("Cisco");
    expect(directScan.label).not.toContain("双引擎");
    expect(directScan.total).toBe(0);

    const dir = makeTmp("devkit-r8-zero-");
    const emptyRoot = join(dir, "empty-skills");
    mkdirSync(emptyRoot, { recursive: true });
    const runSnapshots: ScanStageState[][] = [];
    const runProgress = new TerminalProgress(() => {}, {
      plain: true,
      quiet: true,
      onStages: (stages) => runSnapshots.push(stages),
    });
    const run = await runAudit(
      scanOptions({
        roots: [{ agent: "Claude Code", path: emptyRoot, declared: emptyRoot }],
        db_path: join(dir, "devkit.db"),
        output_dir: join(dir, "out"),
        report_formats: [],
        engines: ["cisco"],
        no_cache: true,
      }),
      { progress: runProgress.call },
    );
    expect(run.exitCode).toBe(0);
    const final = runSnapshots.at(-1)!;
    const scan = final.find((s) => s.id === "scan")!;
    expect(scan.status).toBe("skipped");
    expect(scan.label).toContain("Cisco");
    expect(final.some((s) => s.status === "active")).toBe(false);
  });

  test("P2-03: isolate plan/confirm commands preserve quoted custom --db-path", async () => {
    const dir = makeTmp("devkit-r8-cmd-");
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const assetsRoot = join(dir, "skills");
    const realSkill = makeSkillTree(assetsRoot, "demo");
    const dbPath = join(dir, "db with space", "dev kit.db");
    const db = openDatabase(dbPath)!;
    seedAsset(db, "asset-cmd", realSkill, [["A", realSkill]]);
    db.close();

    const planResult = await cli(
      [
        "skills",
        "isolate",
        "plan",
        "--asset-id",
        "asset-cmd",
        "--reason",
        "command test",
        "--operator",
        "tester",
        "--extra",
        assetsRoot,
        "--db-path",
        dbPath,
      ],
      home,
    );
    expect(planResult.code).toBe(0);
    const quotedDb = quoteShellArg(dbPath);
    expect(quotedDb).not.toBe(dbPath);
    expect(planResult.stdout).toContain(`执行 devctl skills isolate apply --plan plan-`);
    expect(planResult.stdout).toContain(`--db-path ${quotedDb} --yes`);
    expect(planResult.stdout).toContain(`回滚 devctl skills isolate restore --id iso-`);
    expect(planResult.stdout.split(`--db-path ${quotedDb}`).length - 1).toBe(2);

    const plansDir = join(home, ".local", "share", "devkit", "isolation-plans");
    const [planName] = readdirSync(plansDir);
    const planFile = join(plansDir, planName!);
    const plan = JSON.parse(readFileSync(planFile, "utf8")) as { isolation_id: string };

    const reg = buildRegistry();
    let rollback = "";
    let confirmCalls = 0;
    const applyRes = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", planFile, "--db-path", dbPath, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: (_op, desc) => {
          confirmCalls++;
          rollback = desc?.rollback ?? "";
          return false;
        },
      },
    );
    expect(applyRes.code).toBe(2);
    expect(confirmCalls).toBe(1);
    expect(rollback).toBe(isolateRestoreCommand({ id: plan.isolation_id, dbPath, yes: true }));
    expect(rollback).toContain(`--db-path ${quotedDb}`);
    expect(rollback).toContain("--yes");
  });

  test("P2-03: relative --db-path is serialized as absolute and restore refuses missing DB without creating it", async () => {
    const dir = makeTmp("devkit-r8-relative-");
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const assetsRoot = join(dir, "skills");
    const realSkill = makeSkillTree(assetsRoot, "demo");
    const relativeDb = join("data with space", "dev kit.db");
    const absoluteDb = join(home, relativeDb);
    const db = openDatabase(absoluteDb)!;
    seedAsset(db, "asset-relative", realSkill, [["A", realSkill]]);
    db.close();

    const planResult = await cli(
      [
        "skills",
        "isolate",
        "plan",
        "--asset-id",
        "asset-relative",
        "--reason",
        "relative path test",
        "--operator",
        "tester",
        "--extra",
        assetsRoot,
        "--db-path",
        relativeDb,
      ],
      home,
    );
    expect(planResult.code).toBe(0);
    const quotedAbsolute = quoteShellArg(absoluteDb);
    expect(planResult.stdout).toContain(`执行 devctl skills isolate apply --plan plan-`);
    expect(planResult.stdout.split(`--db-path ${quotedAbsolute}`).length - 1).toBe(2);

    const missingParent = join(dir, "never-created");
    const missingDb = join(missingParent, "devkit.db");
    let confirmCalls = 0;
    const restoreRes = await executeCaptured(
      buildRegistry(),
      ["skills", "isolate", "restore", "--id", "iso-missing", "--db-path", missingDb, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: () => {
          confirmCalls++;
          return true;
        },
      },
    );
    expect(restoreRes.code).toBe(2);
    expect(restoreRes.stderr).toContain("隔离数据库不存在");
    expect(confirmCalls).toBe(0);
    expect(existsSync(missingDb)).toBe(false);
    expect(existsSync(missingParent)).toBe(false);
  });
});
