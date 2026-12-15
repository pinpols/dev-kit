import { afterAll, expect, test } from "bun:test";
import {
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
import { probeTool, ToolProbeCache } from "../src/adapters/tool.ts";
import {
  assertWithinRoot,
  atomicWriteFile,
  escapesRoot,
  isDir,
  isFile,
  isSymlink,
  lexists,
  PathBoundaryError,
  sha256File,
  sha256Text,
} from "../src/core/fs.ts";
import { LockBusyError, withFileLock } from "../src/core/lock.ts";
import {
  createPlanEnvelope,
  mutateWithBackup,
  PlanError,
  readPlanFile,
  verifyPlanEnvelope,
  writePlanFile,
} from "../src/core/plan.ts";
import { check, checksExitCode } from "../src/core/status.ts";
import { posixModes } from "./helpers/platform.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-core-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("fs primitives: assertWithinRoot allows child and rejects traversal / symlink escape", () => {
  const root = tmp();
  const outside = tmp();
  const child = join(root, "sub", "file.txt");
  mkdirSync(join(root, "sub"), { recursive: true });
  writeFileSync(child, "hello");

  expect(assertWithinRoot(child, root)).toBe(child);
  expect(isFile(child)).toBe(true);
  expect(isDir(join(root, "sub"))).toBe(true);
  expect(isSymlink(child)).toBe(false);
  expect(sha256File(child)).toBe(sha256Text("hello"));

  expect(() => assertWithinRoot(join(root, "..", "escape"), root)).toThrow(PathBoundaryError);

  const escapeLink = join(root, "bad-link");
  symlinkSync(outside, escapeLink, "dir");
  expect(isSymlink(escapeLink)).toBe(true);
  expect(() => assertWithinRoot(escapeLink, root)).toThrow(PathBoundaryError);
});

test("escapesRoot recognises the separator it is given", () => {
  expect(escapesRoot("sub/file.txt", "/")).toBe(false);
  expect(escapesRoot("sub\\file.txt", "\\")).toBe(false);
  expect(escapesRoot("..", "/")).toBe(true);
  expect(escapesRoot("../escape", "/")).toBe(true);
  // Windows `relative()` output never contains a POSIX prefix.
  expect(escapesRoot("..\\escape", "\\")).toBe(true);
});

test("fs primitives: atomicWriteFile writes restrictively and leaves no temp files", () => {
  const dir = tmp();
  const target = join(dir, "nested", "manifest.json");
  atomicWriteFile(target, '{"ok":true}\n');

  expect(readFileSync(target, "utf8")).toBe('{"ok":true}\n');
  // POSIX mode bits do not exist on Windows (ACL-backed); see docs/windows-status.md.
  if (posixModes) expect(statSync(target).mode & 0o777).toBe(0o600);
  expect(readdirSync(join(dir, "nested"))).toEqual(["manifest.json"]);
});

test("lock: withFileLock enforces mutual exclusion and reclaims stale dead-PID lock", async () => {
  const dir = tmp();
  const lockPath = join(dir, "skills.lock");

  let ran = false;
  await withFileLock(
    lockPath,
    async () => {
      ran = true;
      expect(lexists(lockPath)).toBe(true);
      await expect(withFileLock(lockPath, () => "second")).rejects.toThrow(LockBusyError);
    },
    { purpose: "test-run" },
  );
  expect(ran).toBe(true);
  expect(lexists(lockPath)).toBe(false);

  // Dead PID stale lock is reclaimed automatically
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999_999_999, created_at: "2020-01-01T00:00:00Z", purpose: "crashed" }),
  );
  const value = await withFileLock(lockPath, () => "reclaimed");
  expect(value).toBe("reclaimed");
  expect(lexists(lockPath)).toBe(false);
});

test("plan: create/write/read verifies checksum and rejects tampered plan", () => {
  const dir = tmp();
  const planPath = join(dir, "plan.json");
  const plan = createPlanEnvelope({
    plan_id: "plan-001",
    module: "skills",
    action: "unify",
    operator: "tester",
    reason: "dedupe",
    items: [{ target: "/tmp/a" }],
  });

  expect(verifyPlanEnvelope(plan)).toBe(true);
  writePlanFile(planPath, plan);
  const loaded = readPlanFile<{ target: string }>(planPath);
  expect(loaded.items[0]?.target).toBe("/tmp/a");

  // Tamper with the plan file -> readPlanFile must reject
  const tampered = { ...loaded, reason: "tampered" };
  writeFileSync(planPath, JSON.stringify(tampered));
  expect(() => readPlanFile(planPath)).toThrow(PlanError);
});

test("plan: mutateWithBackup backs up, refuses overwrite, and rolls back on failure", async () => {
  const dir = tmp();
  const src = join(dir, "orig");
  const bak = join(dir, "bak", "orig");
  writeFileSync(src, "original-bytes");

  // Rollback on error
  await expect(
    mutateWithBackup(src, bak, () => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
  expect(readFileSync(src, "utf8")).toBe("original-bytes");
  expect(existsSync(bak)).toBe(false);

  // Successful mutation
  const res = await mutateWithBackup(src, bak, () => {
    writeFileSync(src, "mutated-bytes");
  });
  expect(res.backup).toBe(bak);
  expect(readFileSync(src, "utf8")).toBe("mutated-bytes");
  expect(readFileSync(bak, "utf8")).toBe("original-bytes");

  // Refuses to overwrite existing backup
  await expect(mutateWithBackup(src, bak, () => {})).rejects.toThrow(PlanError);
});

test("status: checksExitCode aggregates ERROR > WARN > OK/INFO/SKIP", () => {
  expect(checksExitCode([check("a", "OK", "fine"), check("b", "INFO", "note")])).toBe(0);
  expect(checksExitCode([check("a", "OK", "fine"), check("b", "WARN", "careful")])).toBe(1);
  expect(checksExitCode([check("a", "WARN", "careful"), check("b", "ERROR", "broken")])).toBe(3);
});

test("adapters/tool: probeTool and ToolProbeCache handle missing and available tools", async () => {
  const missing = await probeTool("devkit-definitely-not-a-real-binary-xyz");
  expect(missing.available).toBe(false);
  expect(missing.path).toBeNull();

  const cache = new ToolProbeCache();
  const first = cache.probe("sh");
  const second = cache.probe("sh");
  expect(first).toBe(second);
  const probed = await first;
  expect(probed.available).toBe(true);
  expect(probed.path).toBeTruthy();
});
