import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatUnifyText,
  isExcludedSkill,
  runUnify,
  unifyHooks,
} from "../src/modules/skills/unify.ts";
import { isolatedHome } from "./helpers/platform.ts";
import { makeSkillTree } from "./skills-helpers.ts";

const MAIN = join(import.meta.dir, "..", "src", "main.ts");

async function runCli(argv: string[], home: string) {
  const proc = Bun.spawn([process.execPath, MAIN, ...argv], {
    env: isolatedHome(home, { PATH: "/usr/bin:/bin", NO_COLOR: "1" }),
    cwd: home,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-unify-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("isExcludedSkill filters hidden, arkcli-, byted-, and protected names", () => {
  expect(isExcludedSkill(".git")).toBe(true);
  expect(isExcludedSkill("arkcli-chat")).toBe(true);
  expect(isExcludedSkill("byted-web-search")).toBe(true);
  expect(isExcludedSkill("claude-cleanup")).toBe(true);
  expect(isExcludedSkill("codex-primary-runtime")).toBe(true);
  expect(isExcludedSkill("agent-browser")).toBe(false);
});

test("missing master returns exitCode 3 and ERROR", async () => {
  const home = tmp();
  const res = await runUnify({
    home,
    master: join(home, "no-such-master"),
    roots: [join(home, ".claude", "skills")],
    checkXattr: false,
  });
  expect(res.exitCode).toBe(3);
  expect(res.counts.ERROR).toBe(1);
  expect(res.backup_dir).toBeNull();
});

test("dry-run classifies PLAN, CONFLICT, SHARED, WARN, KEEP, SKIP without mutating", async () => {
  const home = tmp();
  const master = join(home, ".cc-switch", "skills");
  const claude = join(home, ".claude", "skills");
  mkdirSync(master, { recursive: true });
  mkdirSync(claude, { recursive: true });

  // Identical -> PLAN
  makeSkillTree(master, "same", "# Same\n");
  makeSkillTree(claude, "same", "# Same\n");

  // Different content -> CONFLICT
  makeSkillTree(master, "diff", "# Master\n");
  makeSkillTree(claude, "diff", "# Agent\n");

  // Already shared -> SHARED
  makeSkillTree(master, "shared-one", "# Shared\n");
  symlinkSync(join(master, "shared-one"), join(claude, "shared-one"), "dir");

  // Broken symlink -> WARN
  symlinkSync(join(master, "ghost"), join(claude, "broken"), "dir");

  // External symlink -> KEEP
  const ext = join(home, "external-skill");
  makeSkillTree(ext, "ext", "# Ext\n");
  symlinkSync(join(ext, "ext"), join(claude, "ext-link"), "dir");

  // Excluded -> SKIP
  makeSkillTree(claude, "arkcli-chat", "# Ark\n");

  // Absent from master -> KEEP
  makeSkillTree(claude, "local-only", "# Local\n");

  // Internal symlink -> KEEP
  makeSkillTree(master, "has-link", "# Link\n");
  makeSkillTree(claude, "has-link", "# Link\n");
  symlinkSync(join(claude, "has-link", "SKILL.md"), join(claude, "has-link", "alias.md"));

  // Hardlink -> KEEP
  makeSkillTree(master, "has-hardlink", "# Hard\n");
  makeSkillTree(claude, "has-hardlink", "# Hard\n");
  linkSync(join(claude, "has-hardlink", "SKILL.md"), join(claude, "has-hardlink", "hard.md"));

  const res = await runUnify({
    home,
    master,
    roots: [claude],
    checkXattr: false,
  });

  expect(res.exitCode).toBe(0);
  expect(res.mode).toBe("dry-run");
  expect(res.backup_dir).toBeNull();
  expect(res.counts.PLAN).toBe(1);
  expect(res.counts.CONFLICT).toBe(1);
  expect(res.counts.SHARED).toBe(1);
  expect(res.counts.WARN).toBe(1);
  expect(res.counts.SKIP).toBe(1);
  expect(res.counts.KEEP).toBe(4);
  // Dry-run never mutates
  expect(lstatSync(join(claude, "same")).isSymbolicLink()).toBe(false);

  const brief = formatUnifyText(res, { verbose: false });
  expect(brief).toContain("[PLAN");
  expect(brief).toContain("[CONFLICT]");
  expect(brief).toContain("待合并 1");
  expect(brief).toContain("devctl skills unify apply --yes");
  expect(brief).not.toContain("[SKIP");
  expect(brief).not.toContain("[SHARED");
  expect(brief).not.toContain("[KEEP");

  const full = formatUnifyText(res, { verbose: true });
  expect(full).toContain("[SKIP");
  expect(full).toContain("[SHARED");
  expect(full).toContain("[KEEP");
});

test("apply backs up original, replaces with symlink, and subsequent check is SHARED", async () => {
  const home = tmp();
  const master = join(home, ".cc-switch", "skills");
  const claude = join(home, ".claude", "skills");
  const backupBase = join(home, "reports");
  mkdirSync(master, { recursive: true });
  mkdirSync(claude, { recursive: true });

  makeSkillTree(master, "alpha", "# Alpha\n");
  makeSkillTree(claude, "alpha", "# Alpha\n");
  makeSkillTree(master, "beta", "# Beta Master\n");
  makeSkillTree(claude, "beta", "# Beta Diverged\n");

  const applied = await runUnify({
    home,
    apply: true,
    master,
    roots: [claude],
    backupBase,
    checkXattr: false,
  });

  expect(applied.exitCode).toBe(0);
  expect(applied.counts.OK).toBe(1);
  expect(applied.counts.CONFLICT).toBe(1);
  expect(applied.backup_dir).toBeTruthy();

  const target = join(claude, "alpha");
  expect(lstatSync(target).isSymbolicLink()).toBe(true);
  expect(readlinkSync(target)).toBe(join(master, "alpha"));

  // Original backup and reports exist
  const bdir = applied.backup_dir as string;
  expect(existsSync(join(bdir, "unify.log"))).toBe(true);
  expect(existsSync(join(bdir, "summary.md"))).toBe(true);
  expect(existsSync(join(bdir, "results.csv"))).toBe(true);
  expect(
    readFileSync(join(bdir, "backup", ".claude", "skills", "alpha", "SKILL.md"), "utf8"),
  ).toContain("# Alpha");
  // Diverged copy untouched
  expect(lstatSync(join(claude, "beta")).isSymbolicLink()).toBe(false);

  // Re-check sees SHARED and no PLAN
  const recheck = await runUnify({
    home,
    master,
    roots: [claude],
    checkXattr: false,
  });
  expect(recheck.counts.SHARED).toBe(1);
  expect(recheck.counts.PLAN).toBeUndefined();
});

test("CLI skills unify apply requires --yes and check/apply work end-to-end", async () => {
  const home = tmp();
  const master = join(home, ".cc-switch", "skills");
  const extra = join(home, "custom-agent", "skills");
  const backupBase = join(home, "reports");
  mkdirSync(master, { recursive: true });
  mkdirSync(extra, { recursive: true });
  makeSkillTree(master, "demo", "# Demo\n");
  makeSkillTree(extra, "demo", "# Demo\n");

  // apply without --yes -> rejected (exit 2), no mutation
  const denied = await runCli(
    ["skills", "unify", "apply", "--master", master, "--extra", extra, "--backup-dir", backupBase],
    home,
  );
  expect(denied.exitCode).toBe(2);
  expect(lstatSync(join(extra, "demo")).isSymbolicLink()).toBe(false);

  // check --json -> PLAN
  const checked = await runCli(
    ["skills", "unify", "check", "--master", master, "--extra", extra, "--json"],
    home,
  );
  expect(checked.exitCode).toBe(0);
  const checkData = JSON.parse(checked.stdout) as { mode: string; counts: Record<string, number> };
  expect(checkData.mode).toBe("dry-run");
  expect(checkData.counts.PLAN).toBe(1);

  // apply --yes --json -> OK
  const applied = await runCli(
    [
      "skills",
      "unify",
      "apply",
      "--master",
      master,
      "--extra",
      extra,
      "--backup-dir",
      backupBase,
      "--yes",
      "--json",
    ],
    home,
  );
  expect(applied.exitCode).toBe(0);
  const applyData = JSON.parse(applied.stdout) as { mode: string; counts: Record<string, number> };
  expect(applyData.mode).toBe("apply");
  expect(applyData.counts.OK).toBe(1);
  expect(lstatSync(join(extra, "demo")).isSymbolicLink()).toBe(true);
});

test("Windows EPERM on symlink creation rolls back original directory with actionable guidance", async () => {
  const home = tmp();
  const master = join(home, ".cc-switch", "skills");
  const claude = join(home, ".claude", "skills");
  const backupBase = join(home, "reports");
  mkdirSync(master, { recursive: true });
  mkdirSync(claude, { recursive: true });
  makeSkillTree(master, "demo", "# Demo\n");
  makeSkillTree(claude, "demo", "# Demo\n");

  const origSymlink = unifyHooks.symlink;
  const origIsWin = unifyHooks.isWindows;
  unifyHooks.isWindows = () => true;
  unifyHooks.symlink = () => {
    const err = new Error("operation not permitted") as NodeJS.ErrnoException;
    err.code = "EPERM";
    throw err;
  };
  try {
    const res = await runUnify({
      apply: true,
      home,
      master,
      roots: [claude],
      backupBase,
      checkXattr: false,
    });
    expect(res.exitCode).toBe(3);
    expect(res.counts.ERROR).toBe(1);
    const rec = res.records.find((r) => r.status === "ERROR");
    expect(rec?.message).toContain("开发者模式");
    // Original directory was restored cleanly
    const target = join(claude, "demo");
    expect(lstatSync(target).isDirectory()).toBe(true);
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(target, "SKILL.md"), "utf8")).toContain("# Demo");
  } finally {
    unifyHooks.symlink = origSymlink;
    unifyHooks.isWindows = origIsWin;
  }
});
