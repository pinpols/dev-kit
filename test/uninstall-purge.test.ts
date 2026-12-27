import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "../src/core/db.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { applyPlan, createPlan, restore } from "../src/modules/skills/isolation.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const UNINSTALL_SH = join(REPO_ROOT, "scripts", "uninstall.sh");
const IS_WIN = process.platform === "win32";

const tmpDirs: string[] = [];

function makeTempHome(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-purge-loop-")));
  tmpDirs.push(dir);
  return dir;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function seedSkillAsset(db: Database, skillDir: string, assetId = "asset-1"): string {
  const [digest, status] = fingerprintTree(skillDir);
  db.run(
    "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash," +
      " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
    [
      assetId,
      skillDir,
      skillDir.split("/").pop() ?? "skill",
      digest,
      status,
      "VERIFIED_LOCAL",
      "now",
    ],
  );
  db.run(
    "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
    [assetId, "Claude Code", skillDir, "用户目录候选", "now"],
  );
  return assetId;
}

function runUninstall(home: string, prefix: string, extraArgs: string[]) {
  const proc = Bun.spawnSync(["bash", UNINSTALL_SH, "--prefix", prefix, ...extraArgs], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOME: home,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    try {
      chmodSync(join(d, ".local", "share", "devkit", "devkit.db"), 0o600);
    } catch {}
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

describe("uninstall --purge isolation safety & restore closure (P0-01 & P1-01)", () => {
  test.skipIf(IS_WIN)(
    "refuses --purge when custom --quarantine-dir has APPLIED isolation and preserves full restore closure",
    () => {
      const home = makeTempHome();
      const prefix = join(home, ".local", "bin");
      const cfgDir = join(home, ".config", "devkit");
      const cacheDir = join(home, ".cache", "devkit");
      const dataDir = join(home, ".local", "share", "devkit");
      const customQuarantine = join(dataDir, "held");
      const plansDir = join(dataDir, "isolation-plans");
      const dbPath = join(dataDir, "devkit.db");
      const skillDir = join(home, ".claude", "skills", "custom-iso-skill");
      const skillBody = "---\nname: custom-iso-skill\ndescription: test\n---\n# Body\n";
      const expectedHash = sha256(skillBody);

      mkdirSync(prefix, { recursive: true });
      mkdirSync(cfgDir, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(cfgDir, "config.toml"), "log_level = 'info'\n");
      writeFileSync(join(skillDir, "SKILL.md"), skillBody);

      const db = new Database(dbPath).open();
      const skillsRoot = join(home, ".claude", "skills");
      const assetId = seedSkillAsset(db, skillDir);
      const plan = createPlan(db, {
        asset_id: assetId,
        reason: "round4-custom-quarantine",
        operator: "tester",
        roots: [skillsRoot],
        quarantine_root: customQuarantine,
        plans_dir: plansDir,
      });
      const planPath = join(plansDir, `${plan.plan_id}.json`);
      const applied = applyPlan(db, planPath);
      db.close();

      expect(applied.status).toBe("APPLIED");
      expect(existsSync(skillDir)).toBe(false);
      expect(existsSync(applied.quarantine_path)).toBe(true);

      // Dry-run and real --purge --yes MUST both refuse (exit 3) and keep custom quarantine + DB intact.
      const dryRes = runUninstall(home, prefix, ["--purge", "--dry-run"]);
      expect(dryRes.code).toBe(3);

      const purgeRes = runUninstall(home, prefix, ["--purge", "--yes"]);
      expect(purgeRes.code).toBe(3);
      expect(existsSync(applied.quarantine_path)).toBe(true);
      expect(existsSync(dbPath)).toBe(true);
      expect(existsSync(planPath)).toBe(true);

      // Simulate reinstall + restore: original asset MUST come back with identical SHA-256.
      const db2 = new Database(dbPath).open();
      const restored = restore(db2, applied.isolation_id, { operator: "tester" });
      db2.close();
      expect(restored.status).toBe("RESTORED");
      expect(existsSync(join(skillDir, "SKILL.md"))).toBe(true);
      expect(sha256(readFileSync(join(skillDir, "SKILL.md"), "utf8"))).toBe(expectedHash);

      // Once restored (zero APPLIED records), --purge --yes succeeds and cleans all DevKit dirs.
      const cleanPurge = runUninstall(home, prefix, ["--purge", "--yes"]);
      expect(cleanPurge.code).toBe(0);
      expect(existsSync(cfgDir)).toBe(false);
      expect(existsSync(cacheDir)).toBe(false);
      expect(existsSync(dataDir)).toBe(false);
    },
  );

  test.skipIf(IS_WIN)(
    "refuses --purge when default quarantine has APPLIED isolation so devkit.db stays intact for restore",
    () => {
      const home = makeTempHome();
      const prefix = join(home, ".local", "bin");
      const dataDir = join(home, ".local", "share", "devkit");
      const dbPath = join(dataDir, "devkit.db");
      const skillDir = join(home, ".claude", "skills", "default-iso-skill");
      const skillBody = "---\nname: default-iso-skill\ndescription: test\n---\n# Default\n";
      const expectedHash = sha256(skillBody);

      mkdirSync(prefix, { recursive: true });
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), skillBody);

      const db = new Database(dbPath).open();
      const skillsRoot = join(home, ".claude", "skills");
      const plansDir = join(dataDir, "isolation-plans");
      const assetId = seedSkillAsset(db, skillDir);
      const plan = createPlan(db, {
        asset_id: assetId,
        reason: "round4-default-quarantine",
        operator: "tester",
        roots: [skillsRoot],
        quarantine_root: join(dataDir, "quarantine"),
        plans_dir: plansDir,
      });
      const planPath = join(plansDir, `${plan.plan_id}.json`);
      const applied = applyPlan(db, planPath);
      db.close();
      expect(applied.status).toBe("APPLIED");

      const purgeRes = runUninstall(home, prefix, ["--purge", "--yes"]);
      expect(purgeRes.code).toBe(3);
      expect(existsSync(dbPath)).toBe(true);
      expect(existsSync(applied.quarantine_path)).toBe(true);

      const db2 = new Database(dbPath).open();
      const restored = restore(db2, applied.isolation_id, { operator: "tester" });
      db2.close();
      expect(restored.status).toBe("RESTORED");
      expect(sha256(readFileSync(join(skillDir, "SKILL.md"), "utf8"))).toBe(expectedHash);
    },
  );

  test.skipIf(IS_WIN)(
    "R5-01 & R5-02: multi-DB (--db-path alt.db) + custom quarantine refuses purge with ZERO side effects on devctl/manifest",
    () => {
      const home = makeTempHome();
      const prefix = join(home, ".local", "bin");
      const dataDir = join(home, ".local", "share", "devkit");
      const defaultDbPath = join(dataDir, "devkit.db");
      const altDbPath = join(home, "alt.db");
      const customQuarantine = join(dataDir, "held");
      const plansDir = join(dataDir, "isolation-plans");
      const skillDir = join(home, ".claude", "skills", "multi-db-skill");
      const skillBody = "---\nname: multi-db-skill\ndescription: multi-db test\n---\n# Payload\n";
      const expectedHash = sha256(skillBody);

      mkdirSync(prefix, { recursive: true });
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), skillBody);

      // Install a real manifest-tracked wrapper pointing to repo src/main.ts to test R5-02 zero side effects.
      const devctlBin = join(prefix, "devctl");
      const wrapperBody = `#!/bin/sh\nexec "${process.execPath}" run "${join(REPO_ROOT, "src", "main.ts")}" "$@"\n`;
      writeFileSync(devctlBin, wrapperBody, { mode: 0o755 });
      const binSha = sha256(wrapperBody);
      const manifestPath = join(prefix, ".devkit-manifest");
      writeFileSync(manifestPath, `${binSha}  ${devctlBin}\n`);

      // Default devkit.db exists with ZERO isolation records, while alt.db holds the real APPLIED record.
      const defaultDb = new Database(defaultDbPath).open();
      defaultDb.close();

      const altDb = new Database(altDbPath).open();
      const skillsRoot = join(home, ".claude", "skills");
      const assetId = seedSkillAsset(altDb, skillDir);
      const plan = createPlan(altDb, {
        asset_id: assetId,
        reason: "round5-multi-db",
        operator: "tester",
        roots: [skillsRoot],
        quarantine_root: customQuarantine,
        plans_dir: plansDir,
      });
      const planPath = join(plansDir, `${plan.plan_id}.json`);
      const applied = applyPlan(altDb, planPath);
      altDb.close();
      expect(applied.status).toBe("APPLIED");
      expect(existsSync(applied.quarantine_path)).toBe(true);

      // Both --purge --dry-run and --purge --yes MUST refuse (exit 3) AND leave devctl + manifest untouched!
      const dryRes = runUninstall(home, prefix, ["--purge", "--dry-run"]);
      expect(dryRes.code).toBe(3);

      const purgeRes = runUninstall(home, prefix, ["--purge", "--yes"]);
      expect(purgeRes.code).toBe(3);
      expect(existsSync(devctlBin)).toBe(true);
      expect(existsSync(manifestPath)).toBe(true);
      expect(existsSync(applied.quarantine_path)).toBe(true);
      expect(existsSync(defaultDbPath)).toBe(true);

      // Restore using alt.db MUST succeed with identical SHA-256 and update plan.json to RESTORED.
      const altDb2 = new Database(altDbPath).open();
      const restored = restore(altDb2, applied.isolation_id, { operator: "tester" });
      altDb2.close();
      expect(restored.status).toBe("RESTORED");
      expect(sha256(readFileSync(join(skillDir, "SKILL.md"), "utf8"))).toBe(expectedHash);

      // Now that alt.db restored the asset and updated plan.json, --purge --yes succeeds cleanly.
      const cleanPurge = runUninstall(home, prefix, ["--purge", "--yes"]);
      expect(cleanPurge.code).toBe(0);
      expect(existsSync(devctlBin)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
      expect(existsSync(dataDir)).toBe(false);
    },
  );

  test.skipIf(IS_WIN || process.getuid?.() === 0)(
    "refuses --purge fail-closed when devkit.db is unreadable",
    () => {
      const home = makeTempHome();
      const prefix = join(home, ".local", "bin");
      const dataDir = join(home, ".local", "share", "devkit");
      const dbPath = join(dataDir, "devkit.db");

      mkdirSync(prefix, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(dbPath, "not-readable");
      chmodSync(dbPath, 0o000);

      const purgeRes = runUninstall(home, prefix, ["--purge", "--yes"]);
      expect(purgeRes.code).toBe(3);
      expect(existsSync(dataDir)).toBe(true);
      expect(existsSync(dbPath)).toBe(true);
    },
  );
});
