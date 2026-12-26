import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRegistry } from "../src/commands/index.ts";
import { Database } from "../src/core/db.ts";
import { recordFindings } from "../src/modules/skills/audit.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { createPlan } from "../src/modules/skills/isolation.ts";
import {
  Completeness,
  EngineResult,
  Finding,
  ReviewStatus,
  TaskStatus,
} from "../src/modules/skills/models.ts";
import { isolatedHome } from "./helpers/platform.ts";
import { makeSkillTree } from "./skills-helpers.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "skcli-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function cli(argv: string[], home = tmp) {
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

test("cli inventory scan json", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "cli-demo");
  const r = await cli([
    "skills",
    "scan",
    "--inventory-only",
    "--json",
    "--extra",
    root,
    "--output-dir",
    join(tmp, "out"),
    "--db-path",
    join(tmp, "db.sqlite"),
    "--no-open",
  ]);
  expect(r.code).toBe(0);
  const payload = JSON.parse(r.stdout);
  expect(payload.inventory_only).toBe(true);
  expect(payload.summary.skills).toBe(1);
  expect(existsSync(payload.report_path)).toBe(true);
});

test("cli review set and list", async () => {
  const dbPath = join(tmp, "db.sqlite");
  const db = new Database(dbPath).open();
  const finding = new Finding({
    engine: "cisco",
    rule_id: "R1",
    category: "cat",
    severity: "HIGH",
    title: "CLI finding",
    file: "SKILL.md",
    line: 1,
    snippet: "match",
  });
  finding.ensureFingerprint("content");
  const result = new EngineResult({
    engine: "cisco",
    display_name: "Cisco",
    engine_version: "2.3.3",
    rules_fingerprint: "rules",
    status: TaskStatus.OK,
    completeness: Completeness.COMPLETE,
    findings: [finding],
  });
  recordFindings(db, "run-1", { asset_id: "asset" } as never, result, "2026-01-01T00:00:00+00:00");
  db.close();

  const set = await cli([
    "skills",
    "review",
    "set",
    "--fingerprint",
    finding.fingerprint,
    "--status",
    "FALSE_POSITIVE",
    "--note",
    "checked manually",
    "--reviewer",
    "tester",
    "--db-path",
    dbPath,
    "--json",
  ]);
  expect(set.code).toBe(0);
  const saved = JSON.parse(set.stdout);
  expect(saved.status).toBe(ReviewStatus.FALSE_POSITIVE);
  expect("note" in saved).toBe(false);

  const list = await cli(["skills", "review", "list", "--json", "--db-path", dbPath]);
  expect(list.code).toBe(0);
  const rows = JSON.parse(list.stdout);
  expect(rows[0].finding_fingerprint).toBe(finding.fingerprint);
  expect(rows[0].finding_title).toBe("CLI finding");
  expect("note" in rows[0]).toBe(false);

  const missing = await cli([
    "skills",
    "review",
    "set",
    "--fingerprint",
    "nope",
    "--status",
    "MITIGATED",
    "--note",
    "x",
    "--db-path",
    dbPath,
    "--json",
  ]);
  expect(missing.code).toBe(2);
  expect(JSON.parse(missing.stdout).error).toBe("未找到该 finding fingerprint 的扫描记录");
});

test("cli isolate refuses without yes and restores with yes", async () => {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "iso-demo");
  const dbPath = join(tmp, "db.sqlite");
  const db = new Database(dbPath).open();
  const digest = fingerprintTree(skill)[0];
  db.run(
    "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash," +
      " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
    ["asset-iso", skill, "iso-demo", digest, "OK", "VERIFIED_LOCAL", "now"],
  );
  db.run(
    "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
    ["asset-iso", "A", skill, "用户目录候选", "now"],
  );
  const plan = createPlan(db, {
    asset_id: "asset-iso",
    reason: "cli test",
    operator: "tester",
    roots: [root],
    quarantine_root: join(tmp, "q"),
    plans_dir: join(tmp, "plans"),
  });
  db.close();
  const planPath = join(tmp, "plans", `${plan.plan_id}.json`);

  const refused = await cli([
    "skills",
    "isolate",
    "apply",
    "--plan",
    planPath,
    "--db-path",
    dbPath,
  ]);
  expect(refused.code).toBe(2);
  expect(existsSync(skill)).toBe(true);

  const applied = await cli([
    "skills",
    "isolate",
    "apply",
    "--plan",
    planPath,
    "--db-path",
    dbPath,
    "--yes",
  ]);
  expect(applied.code).toBe(0);
  expect(existsSync(skill)).toBe(false);

  const listed = await cli(["skills", "isolate", "list", "--json", "--db-path", dbPath]);
  const rows = JSON.parse(listed.stdout);
  expect(rows[0].status).toBe("APPLIED");
  expect("reason" in rows[0]).toBe(false);

  const restored = await cli([
    "skills",
    "isolate",
    "restore",
    "--id",
    plan.isolation_id,
    "--db-path",
    dbPath,
    "--yes",
  ]);
  expect(restored.code).toBe(0);
  expect(existsSync(skill)).toBe(true);

  const again = await cli([
    "skills",
    "isolate",
    "restore",
    "--id",
    plan.isolation_id,
    "--db-path",
    dbPath,
    "--yes",
    "--json",
  ]);
  expect(again.code).toBe(2);
  expect(JSON.parse(again.stdout).error).toBe(
    "隔离或恢复校验失败，请检查计划、内容哈希、目标路径和记录状态",
  );
});

test("config precedence and authorization", async () => {
  mkdirSync(join(tmp, ".config/devkit"), { recursive: true });
  // Literal TOML string: a Windows path contains `\U`-style sequences that a
  // basic string would reject as an invalid escape.
  writeFileSync(
    join(tmp, ".config/devkit/config.toml"),
    `[scan]\njobs=2\n[storage]\ndb_path='${join(tmp, "db")}'`,
  );
  const root = join(tmp, "root");
  makeSkillTree(root, "demo");
  const scan = async (extra: string[]) =>
    JSON.parse(
      (
        await cli([
          "skills",
          "scan",
          "--inventory-only",
          "--json",
          "--no-db",
          "--extra",
          root,
          "--output-dir",
          join(tmp, "out"),
          ...extra,
        ])
      ).stdout,
    );
  expect((await scan([])).options.jobs).toBe(2);
  expect((await scan(["--jobs", "3"])).options.jobs).toBe(3);
  const refused = await cli(["skills", "isolate", "restore", "--id", "x", "--json"]);
  expect(refused.code).toBe(2);
  expect(JSON.parse(refused.stdout).code).toBe(2);
  expect(existsSync(join(tmp, "db"))).toBe(false);
  writeFileSync(join(tmp, ".config/devkit/config.toml"), "invalid");
  expect((await cli(["--version"])).code).toBe(0);
  expect((await cli(["skills", "scan", "--json"])).code).toBe(2);
});

test("status and list commands do not create a database", async () => {
  const db = join(tmp, "absent.db");
  for (const cmd of [["status"], ["skills", "review", "list"], ["skills", "isolate", "list"]]) {
    const r = await cli([...cmd, "--db-path", db, "--json"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(JSON.stringify(data) === "[]" || data.state === "unchecked").toBe(true);
    expect(existsSync(db)).toBe(false);
  }
});

test("reports and full inventory", async () => {
  makeSkillTree(join(tmp, ".codex/plugins/cache"), "sample");
  const out = join(tmp, "out");
  const old = join(out, "agent-security-test");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "inventory.json"), "{}");
  for (const [extra, count] of [
    [[], 0],
    [["--full"], 1],
  ] as [string[], number][]) {
    const r = await cli([
      "skills",
      "scan",
      "--inventory-only",
      "--no-db",
      "--incremental",
      "--output-dir",
      out,
      "--json",
      ...extra,
    ]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).summary.skills).toBe(count);
  }
  const reports = await cli(["skills", "reports", "--output-dir", out, "--json"]);
  expect(JSON.parse(reports.stdout).length).toBe(3);
  expect(readdirSync(out).length).toBe(3);
});

test("registry mirrors the Python registration", () => {
  const reg = buildRegistry();
  const skills = reg.find(["skills"])!;
  expect(skills.summary).toBe("Skills 安全审计（双引擎、只读、可复核）");
  expect([...skills.children.keys()]).toEqual([
    "scan",
    "review",
    "isolate",
    "reports",
    "unify",
    "diff",
    "verify",
    "collisions",
  ]);
  expect([...reg.find(["skills", "review"])!.children.keys()]).toEqual(["list", "set"]);
  expect([...reg.find(["skills", "isolate"])!.children.keys()]).toEqual([
    "plan",
    "apply",
    "restore",
    "list",
  ]);
  const yes = (p: string[]) => reg.find(p)!.spec!.requiresYes ?? false;
  expect(yes(["skills", "isolate", "apply"])).toBe(true);
  expect(yes(["skills", "isolate", "restore"])).toBe(true);
  expect(yes(["skills", "isolate", "plan"])).toBe(false);
  expect(yes(["skills", "isolate", "list"])).toBe(false);
  const scan = reg.find(["skills", "scan"])!.spec!;
  const by = (dest: string) => scan.options!.find((o) => o.dest === dest)!;
  expect(by("engines").choices).toEqual(["cisco", "nvidia"]);
  expect(by("jobs").positive).toBe(true);
  expect(by("open").exclusive).toBe(by("noOpen").exclusive);
  expect(by("plain").exclusive).toBe(by("json").exclusive);
  expect(by("extra").default).toEqual([]);
});

test("scan rejects bad arguments", async () => {
  for (const argv of [
    ["skills", "scan", "--jobs", "0"],
    ["skills", "scan", "--engine", "other"],
    ["skills", "scan", "--plain", "--json"],
    ["skills", "scan", "--open", "--no-open"],
    ["skills", "review", "set", "--fingerprint", "x", "--status", "BAD", "--note", "n"],
  ]) {
    expect((await cli(argv)).code).toBe(2);
  }
});
