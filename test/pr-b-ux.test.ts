import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "../src/cli/parse.ts";
import { buildRegistry } from "../src/commands/index.ts";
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
    expect(msg).toContain("Tab 查看可用参数");
  });

  test("UI3: skills isolate apply describeMutation loads real target, quarantine path, and affected agents", () => {
    const reg = buildRegistry();
    const dir = mkdtempSync(join(tmpdir(), "devkit-prb-plan-"));
    tmpDirs.push(dir);
    const planFile = join(dir, "plan-demo.json");
    writeFileSync(
      planFile,
      JSON.stringify({
        plan_id: "plan-demo",
        isolation_id: "iso-demo",
        original_path: "/tmp/demo-skill",
        quarantine_root: "/tmp/quarantine",
        agents: ["Claude Code", "Codex"],
        status: "PLANNED",
      }),
    );

    const parsed = parse(reg, ["skills", "isolate", "apply", "--plan", planFile, "--yes"]);
    expect(parsed.kind).toBe("args");
    if (parsed.kind !== "args") return;
    const desc = parsed.spec.describeMutation!(parsed.args);
    expect(desc.risk).toBe("high");
    expect(desc.summary).toContain("/tmp/demo-skill");
    expect(desc.summary).toContain("Claude Code · Codex");
    expect(desc.targets).toContain("/tmp/demo-skill");
    expect(desc.targets).toContain(join("/tmp/quarantine", "iso-demo"));
    expect(desc.rollback).toContain("iso-demo");
  });
});
