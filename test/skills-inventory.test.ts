import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessImpact } from "../src/modules/skills/impact.ts";
import {
  AgentRoot,
  discoverAssets,
  fingerprintTree,
  loadRoots,
} from "../src/modules/skills/inventory.ts";
import { SourceStatus } from "../src/modules/skills/models.ts";
import { assessSource } from "../src/modules/skills/source.ts";
import { makeSkillTree } from "./skills-helpers.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "skills-inv-")));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test("identical content across agents is one asset with two sources", () => {
  makeSkillTree(join(tmp, "a"), "shared", "same body\n");
  makeSkillTree(join(tmp, "b"), "shared", "same body\n");
  const roots = [
    new AgentRoot("AgentA", join(tmp, "a"), "a"),
    new AgentRoot("AgentB", join(tmp, "b"), "b"),
  ];
  const [assets, coverage] = discoverAssets(roots);
  expect(assets.length).toBe(1);
  const asset = assets[0];
  expect(asset?.agents).toEqual(["AgentA", "AgentB"]);
  expect(asset?.copies.length).toBe(2);
  expect(asset?.sources.length).toBe(2);
  expect(new Set(asset?.sources.map((s) => s.agent))).toEqual(new Set(["AgentA", "AgentB"]));
  expect(coverage.some((e) => e.status === "OK")).toBe(true);

  const impact = assessImpact(asset as NonNullable<typeof asset>);
  expect(impact.shared).toBe(true);
  expect(impact.impacted_agents).toEqual(["AgentA", "AgentB"]);
  expect(impact.notes.some((n) => n.includes("同内容副本"))).toBe(true);
});

test("mode change changes content fingerprint", () => {
  const skill = makeSkillTree(join(tmp, "root"), "mode");
  const before = fingerprintTree(skill)[0];
  chmodSync(join(skill, "notes.txt"), 0o600);
  const after = fingerprintTree(skill)[0];
  expect(before).not.toBe(after);
});

test("symlink disables content fingerprint", () => {
  const skill = makeSkillTree(join(tmp, "root"), "linked");
  const outside = join(tmp, "outside.txt");
  writeFileSync(outside, "outside");
  symlinkSync(outside, join(skill, "link.txt"));
  const [digest, status, error] = fingerprintTree(skill);
  expect(digest).toBeNull();
  expect(status).toBe("SYMLINK");
  expect(error).toContain("link.txt");

  const roots = [new AgentRoot("Agent", join(tmp, "root"), "root")];
  const [assets] = discoverAssets(roots);
  expect(assets.length).toBe(1);
  expect(assets[0]?.content_hash).toBeNull();
  expect(assets[0]?.fingerprint_status).toBe("SYMLINK");
  const assessment = assessSource(assets[0] as NonNullable<(typeof assets)[0]>, roots);
  expect(assessment.status).toBe(SourceStatus.SUSPICIOUS);
  expect(assessment.symlinks).toBe(1);
});

test("world writable skill is suspicious", () => {
  const skill = makeSkillTree(join(tmp, "root"), "writable");
  chmodSync(skill, 0o777);
  const roots = [new AgentRoot("Agent", join(tmp, "root"), "root")];
  const [assets] = discoverAssets(roots);
  const assessment = assessSource(assets[0] as NonNullable<(typeof assets)[0]>, roots);
  expect(assessment.status).toBe(SourceStatus.SUSPICIOUS);
  expect(assessment.writable_by_others).toBe(true);
  expect(assessment.reasons.some((r) => r.includes("world-writable"))).toBe(true);
});

test("frontmatter name mismatch is advisory not malicious", () => {
  const skill = makeSkillTree(join(tmp, "root"), "dirname");
  writeFileSync(join(skill, "SKILL.md"), "---\nname: another-name\n---\nbody\n");
  const roots = [new AgentRoot("Agent", join(tmp, "root"), "root")];
  const [assets] = discoverAssets(roots);
  const assessment = assessSource(assets[0] as NonNullable<(typeof assets)[0]>, roots);
  expect(assessment.status).toBe(SourceStatus.ADVISORY);
  expect(assessment.declared_name).toBe("another-name");
  expect(assessment.advisories.some((t) => t.includes("目录名"))).toBe(true);
  expect(assessment.advisories.some((t) => t.includes("license"))).toBe(true);
  expect(assessment.advisories[0]).toBe(
    "frontmatter name='another-name' 与目录名 'dirname' 不一致",
  );
});

test("source outside configured roots is suspicious", () => {
  const skill = makeSkillTree(join(tmp, "root"), "outside-root");
  const roots = [new AgentRoot("Agent", join(tmp, "other"), "other")];
  mkdirSync(join(tmp, "other"));
  discoverAssets(roots);
  const assessment = assessSource({ canonical_path: skill }, roots);
  expect(assessment.status).toBe(SourceStatus.SUSPICIOUS);
  expect(assessment.reasons.some((r) => r.includes("outside configured"))).toBe(true);
});

test("broad allowed-tools is advisory and git remote is boolean", () => {
  const skill = makeSkillTree(join(tmp, "root"), "broad");
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: broad\nlicense: MIT\nallowed-tools: [bash, write]\n---\nbody\n",
  );
  mkdirSync(join(skill, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(skill, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(skill, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`);
  writeFileSync(
    join(skill, ".git", "config"),
    '[remote "origin"]\nurl = https://user:secret@example.com/repo.git\n',
  );
  const roots = [new AgentRoot("Agent", join(tmp, "root"), "root")];
  const [assets] = discoverAssets(roots);
  const assessment = assessSource(assets[0] as NonNullable<(typeof assets)[0]>, roots);
  expect(assessment.status).toBe(SourceStatus.ADVISORY);
  expect(assessment.allowed_tools).toBe("[bash, write]");
  expect(assessment.advisories.some((t) => t.includes("allowed-tools"))).toBe(true);
  expect(assessment.git_remote).toBe(true);
  expect(assessment.git_head).toBe("a".repeat(40));
  expect(JSON.stringify(assessment.toDict())).not.toContain("secret");
});

test("load_roots reads toml and resolves relative paths", () => {
  const config = join(tmp, "agents.toml");
  writeFileSync(config, '[skills]\nAgent = [".agent/skills"]\nOther = "custom/skills"\n');
  const roots = loadRoots({ configPath: config, userConfig: join(tmp, "missing.toml") });
  expect(roots.map((r) => [r.agent, r.declared])).toEqual([
    ["Agent", ".agent/skills"],
    ["Other", "custom/skills"],
  ]);
  expect(roots.every((r) => r.path.startsWith("/"))).toBe(true);
});

test("load_roots embedded defaults, full and extra", () => {
  const roots = loadRoots({
    home: tmp,
    userConfig: join(tmp, "none.toml"),
    full: true,
    extra: ["~/x/y/"],
  });
  expect(roots[0]?.agent).toBe("CC Switch");
  expect(roots[0]?.path).toBe(`${tmp}/.cc-switch/skills`);
  expect(roots.some((r) => r.declared === ".claude/plugins")).toBe(true);
  expect(roots[roots.length - 1]).toEqual(new AgentRoot("Custom", `${tmp}/x/y`, "~/x/y/"));
});

test("load_roots rejects dangerous entries", () => {
  const config = join(tmp, "bad.toml");
  writeFileSync(config, '[skills]\nA = ["~"]\n');
  expect(() => loadRoots({ configPath: config, userConfig: join(tmp, "none.toml") })).toThrow(
    "invalid skill path",
  );
});
