import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBranchesForEachRef, parseWorktreesPorcelain } from "../src/adapters/git.ts";
import { run } from "../src/core/runner.ts";
import { branches, worktrees } from "../src/modules/git/inspect.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-git-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("parseWorktreesPorcelain handles main, linked, detached, locked and prunable worktrees", () => {
  const raw = [
    "worktree /repo/main",
    "HEAD 1111111111111111111111111111111111111111",
    "branch refs/heads/main",
    "",
    "worktree /repo/wt-feat",
    "HEAD 2222222222222222222222222222222222222222",
    "detached",
    "locked busy",
    "prunable gitdir file points to non-existent location",
    "",
  ].join("\0");

  const parsed = parseWorktreesPorcelain(raw);
  expect(parsed.length).toBe(2);
  expect(parsed[0]).toMatchObject({ path: "/repo/main", branch: "main", isMain: true });
  expect(parsed[1]).toMatchObject({
    path: "/repo/wt-feat",
    detached: true,
    locked: true,
    lockReason: "busy",
    prunable: true,
    isMain: false,
  });
});

test("parseBranchesForEachRef parses ahead, behind, gone and current markers", () => {
  const raw = [
    "*\0main\0origin/main\0ahead 2, behind 1",
    " \0old-feat\0origin/old-feat\0gone",
    " \0local-only\0\0",
  ].join("\n");

  const parsed = parseBranchesForEachRef(raw);
  expect(parsed).toEqual([
    { name: "main", upstream: "origin/main", ahead: 2, behind: 1, gone: false, current: true },
    {
      name: "old-feat",
      upstream: "origin/old-feat",
      ahead: 0,
      behind: 0,
      gone: true,
      current: false,
    },
    { name: "local-only", upstream: null, ahead: 0, behind: 0, gone: false, current: false },
  ]);
});

test("git worktrees and branches inspect a real temporary repository read-only", async () => {
  const dir = tmp();
  const gitEnv = {
    PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
    GIT_AUTHOR_NAME: "DevKit",
    GIT_AUTHOR_EMAIL: "dev@local",
    GIT_COMMITTER_NAME: "DevKit",
    GIT_COMMITTER_EMAIL: "dev@local",
  };
  await run(["git", "init", "-b", "main", dir], { env: gitEnv });
  writeFileSync(join(dir, "README.md"), "# demo\n");
  await run(["git", "-C", dir, "add", "README.md"], { env: gitEnv });
  await run(["git", "-C", dir, "commit", "-m", "init"], { env: gitEnv });

  const wtChecks = await worktrees({ root: dir });
  expect(wtChecks.length).toBe(1);
  expect(wtChecks[0]?.status).toBe("OK");
  expect(wtChecks[0]?.detail).toContain("main");

  const brChecks = await branches({ root: dir });
  expect(brChecks.length).toBe(1);
  expect(brChecks[0]?.name).toBe("main");
  expect(brChecks[0]?.detail).toContain("* 无上游引用");
});
