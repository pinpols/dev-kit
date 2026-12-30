import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "../src/cli/parse.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { openDatabase } from "../src/core/db.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { createPlan } from "../src/modules/skills/isolation.ts";
import { workbenchSuggestions } from "../src/workbench/candidates.ts";
import { diagnoseParseFailure } from "../src/workbench/ink-commands.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("PR-B UX upgrades (semantic search, instant parameter correction, real confirm preview)", () => {
  test("UI1b: Chinese semantic keywords surface scenario commands for /端口, /清理, /重复", () => {
    const reg = buildRegistry();

    const [, portMatches] = workbenchSuggestions(reg, [], "/端口");
    expect([...portMatches.keys()]).toContain("/security ports");
    expect([...portMatches.keys()]).toContain("/network proxy");

    const [, cleanMatches] = workbenchSuggestions(reg, [], "/清理");
    expect([...cleanMatches.keys()]).toContain("/mac clean-preview");
    expect([...cleanMatches.keys()]).toContain("/mac clean");

    const [, dupMatches] = workbenchSuggestions(reg, [], "/重复");
    expect([...dupMatches.keys()]).toContain("/skills collisions");
    expect([...dupMatches.keys()]).toContain("/skills unify check");
    expect([...dupMatches.keys()]).toContain("/package duplicates");
  });

  test("UI1a: invalid parameter on known command shows exact correction notice instead of '未识别命令'", () => {
    const reg = buildRegistry();
    const argv = ["skills", "scan", "--jobs", "abc"];
    let caught: unknown;
    try {
      parse(reg, argv);
    } catch (e) {
      caught = e;
    }
    const msg = diagnoseParseFailure(reg, [], "/skills scan --jobs abc", argv, caught, new Map());
    expect(msg).not.toContain("未识别命令");
    expect(msg).toContain("--jobs");
    expect(msg).toContain("正整数");
    expect(msg).toContain("Tab 查看可用参数");
  });

  test("UI3: skills isolate apply describeMutation validates real plan against DB and shows real physical path", () => {
    const reg = buildRegistry();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-prb-plan-")));
    tmpDirs.push(dir);
    const sharedSkill = join(dir, "assets", "demo-skill");
    const claudeRoot = join(dir, "claude-skills");
    mkdirSync(sharedSkill, { recursive: true });
    mkdirSync(claudeRoot, { recursive: true });
    writeFileSync(join(sharedSkill, "SKILL.md"), "---\nname: demo-skill\n---\nhello\n");
    const aliasPath = join(claudeRoot, "demo-skill");
    symlinkSync(sharedSkill, aliasPath);

    const dbPath = join(dir, "devkit.db");
    const db = openDatabase(dbPath)!;
    const [digest, status] = fingerprintTree(sharedSkill);
    db.run(
      "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash, fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
      ["asset-demo", sharedSkill, "demo-skill", digest, status, "VERIFIED_LOCAL", "now"],
    );
    db.run(
      "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
      ["asset-demo", "Claude Code", aliasPath, "用户目录候选", "now"],
    );
    const plan = createPlan(db, {
      asset_id: "asset-demo",
      reason: "test",
      operator: "tester",
      roots: [join(dir, "assets"), claudeRoot],
      quarantine_root: join(dir, "quarantine"),
      plans_dir: join(dir, "plans"),
    });
    db.close();
    const planFile = join(dir, "plans", `${plan.plan_id}.json`);

    const parsed = parse(reg, [
      "skills",
      "isolate",
      "apply",
      "--plan",
      planFile,
      "--db-path",
      dbPath,
      "--yes",
    ]);
    expect(parsed.kind).toBe("args");
    if (parsed.kind !== "args") return;
    const desc = parsed.spec.describeMutation!(parsed.args);
    expect(desc.risk).toBe("high");
    expect(desc.targets).toContain(sharedSkill);
    expect(desc.targets).toContain(join(dir, "quarantine", plan.isolation_id));
    expect(desc.details?.join("\n")).toContain(sharedSkill);
    expect(desc.details?.join("\n")).toContain(aliasPath);
    expect(desc.details?.join("\n")).toContain("内容校验  ✓ 一致");
    expect(desc.rollback).toContain(plan.isolation_id);
  });
});
