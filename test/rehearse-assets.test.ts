import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSource, copySkills, listSkillNames, parseArgs } from "../scripts/rehearse-assets.ts";

const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "devkit-rehearsal-test-")));
  roots.push(root);
  return root;
}

function skillDir(source: string, name: string): string {
  const dir = join(source, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `# ${name}\n`);
  return dir;
}

function collectFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stats = lstatSync(path);
    if (stats.isDirectory()) return collectFiles(path);
    return stats.isFile() ? [path] : [];
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("copies nested skills, keeps internal links and reports completeness", () => {
  const root = tempRoot();
  const source = join(root, "skills");
  const alpha = skillDir(source, "alpha");
  mkdirSync(join(alpha, "nested"));
  writeFileSync(join(alpha, "nested", "a.txt"), "a");
  symlinkSync("nested/a.txt", join(alpha, "link.txt"));
  symlinkSync("missing.txt", join(alpha, "dangling.txt"));
  skillDir(source, "beta");
  writeFileSync(join(root, "outside.txt"), "secret");

  const destination = join(root, "copy");
  const report = copySkills(source, destination, 5);

  expect(report.requested).toEqual(["alpha", "beta"]);
  expect(report.copied).toEqual([join(destination, "alpha"), join(destination, "beta")]);
  expect(report.failures).toEqual([]);
  expect(report.complete).toBe(true);
  expect(readFileSync(join(destination, "alpha", "nested", "a.txt"), "utf8")).toBe("a");
  expect(lstatSync(join(destination, "alpha", "link.txt")).isSymbolicLink()).toBe(true);
  expect(lstatSync(join(destination, "alpha", "dangling.txt")).isSymbolicLink()).toBe(true);
  expect(collectFiles(destination).some((path) => path.endsWith("outside.txt"))).toBe(false);
});

test("refuses a nested link that escapes the skill root and keeps the skill out", () => {
  const root = tempRoot();
  const source = join(root, "skills");
  skillDir(source, "alpha");
  const gamma = skillDir(source, "gamma");
  writeFileSync(join(root, "outside.txt"), "secret");
  symlinkSync("../../outside.txt", join(gamma, "escape.txt"));

  const destination = join(root, "copy");
  const report = copySkills(source, destination, 5);

  expect(report.requested).toEqual(["alpha", "gamma"]);
  expect(report.copied).toEqual([join(destination, "alpha")]);
  expect(report.failures).toEqual([
    {
      skill: "gamma",
      path: "escape.txt",
      reason: "symlink escapes skill root: ../../outside.txt",
    },
  ]);
  expect(report.complete).toBe(false);
  expect(existsSync(join(destination, "gamma"))).toBe(false);
  expect(collectFiles(destination).some((path) => path.endsWith("outside.txt"))).toBe(false);
});

test("refuses absolute links even when they point inside the skill root", () => {
  const root = tempRoot();
  const source = join(root, "skills");
  const alpha = skillDir(source, "alpha");
  writeFileSync(join(alpha, "real.txt"), "real");
  symlinkSync(join(alpha, "real.txt"), join(alpha, "abs.txt"));

  const destination = join(root, "copy");
  const report = copySkills(source, destination, 5);

  expect(report.copied).toEqual([]);
  expect(report.failures).toHaveLength(1);
  expect(report.failures[0]?.skill).toBe("alpha");
  expect(report.failures[0]?.reason).toContain("absolute symlink target");
  expect(report.complete).toBe(false);
  expect(existsSync(join(destination, "alpha"))).toBe(false);
});

test("resolves top-level skill symlinks but still bounds their internal links", () => {
  const root = tempRoot();
  const source = join(root, "skills");
  mkdirSync(source, { recursive: true });
  const real = join(root, "elsewhere", "delta");
  mkdirSync(real, { recursive: true });
  writeFileSync(join(real, "SKILL.md"), "# delta\n");
  mkdirSync(join(real, "shared"));
  writeFileSync(join(real, "shared", "b.txt"), "b");
  symlinkSync("shared/b.txt", join(real, "link.txt"));
  symlinkSync(real, join(source, "delta"));
  writeFileSync(join(root, "outside.txt"), "secret");
  writeFileSync(join(real, "notes.txt"), "notes");
  symlinkSync(join(root, "outside.txt"), join(real, "escape.txt"));

  const destination = join(root, "copy");
  const report = copySkills(source, destination, 5);

  expect(report.requested).toEqual(["delta"]);
  expect(report.copied).toEqual([]);
  // The report normalises separators so evidence is stable across platforms.
  const target = join(root, "outside.txt").replaceAll("\\", "/");
  expect(report.failures).toEqual([
    { skill: "delta", path: "escape.txt", reason: `absolute symlink target: ${target}` },
  ]);
  expect(existsSync(join(destination, "delta"))).toBe(false);
});

test("copies the contents of a top-level skill symlink", () => {
  const root = tempRoot();
  const source = join(root, "skills");
  mkdirSync(source, { recursive: true });
  const real = join(root, "elsewhere", "delta");
  mkdirSync(real, { recursive: true });
  writeFileSync(join(real, "SKILL.md"), "# delta\n");
  symlinkSync(real, join(source, "delta"));

  const destination = join(root, "copy");
  const report = copySkills(source, destination, 5);

  expect(report.copied).toEqual([join(destination, "delta")]);
  expect(report.complete).toBe(true);
  expect(lstatSync(join(destination, "delta")).isDirectory()).toBe(true);
  expect(readFileSync(join(destination, "delta", "SKILL.md"), "utf8")).toBe("# delta\n");
});

test.skipIf(process.platform === "win32")(
  "treats unsupported entries as copy failures and removes the partial skill",
  () => {
    const root = tempRoot();
    const source = join(root, "skills");
    const alpha = skillDir(source, "alpha");
    const made = Bun.spawnSync(["mkfifo", join(alpha, "pipe")]);
    if (made.exitCode !== 0) return; // no mkfifo here: the symlink cases still cover failures

    const destination = join(root, "copy");
    const report = copySkills(source, destination, 5);

    expect(report.copied).toEqual([]);
    expect(report.complete).toBe(false);
    expect(report.failures).toEqual([
      { skill: "alpha", path: "pipe", reason: "unsupported file type" },
    ]);
    expect(existsSync(join(destination, "alpha"))).toBe(false);
  },
);

test("requested lists only directories and honours the limit", () => {
  const root = tempRoot();
  const source = join(root, "skills");
  skillDir(source, "b");
  skillDir(source, "a");
  skillDir(source, "c");
  writeFileSync(join(source, "note.txt"), "x");

  expect(listSkillNames(source, 2)).toEqual(["a", "b"]);
});

test("checkSource rejects missing paths and regular files before any temp tree exists", () => {
  const root = tempRoot();
  const missing = checkSource(join(root, "missing"));
  expect(missing).toEqual({ error: `源目录不存在或不可访问: ${join(root, "missing")}` });

  const file = join(root, "file.txt");
  writeFileSync(file, "x");
  expect(checkSource(file)).toEqual({ error: `源路径不是目录: ${file}` });

  const dir = join(root, "skills");
  mkdirSync(dir);
  expect(checkSource(dir)).toEqual({ path: realpathSync(dir) });
});

test("parseArgs rejects invalid limits and unknown flags", () => {
  expect(() => parseArgs(["--limit", "0"])).toThrow("--limit 必须是正整数");
  expect(() => parseArgs(["--limit", "1.5"])).toThrow("--limit 必须是正整数");
  expect(() => parseArgs(["--source", ""])).toThrow("--source 不能为空");
  expect(() => parseArgs(["--nope"])).toThrow("未知参数: --nope");
  expect(parseArgs(["--source", "/tmp/x", "--limit", "2", "--json"]).json).toBe(true);
});
