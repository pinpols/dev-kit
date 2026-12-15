/**
 * Read-only Git worktree & branch adapter (inspired by OpenCode `worktree.ts`
 * & `git.ts` @ e63e5a4).
 *
 * Strictly offline & read-only: passes `--no-optional-locks`, disables prompts,
 * system/global config hooks, lazy fetch, and fsmonitor. Never fetches, pulls,
 * checks out, or deletes branches/worktrees.
 */
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultSafePath, nullDevice } from "../core/platform.ts";
import { run } from "../core/runner.ts";

export interface WorktreeInfo {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  lockReason: string | null;
  prunable: boolean;
  pruneReason: string | null;
  isMain: boolean;
}

export interface BranchInfo {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  current: boolean;
}

/**
 * Isolated environment for read-only git invocations: fixed PATH, no system or
 * global config, no terminal prompts, no lazy fetch. Shared by every adapter and
 * module that shells out to git so POSIX-only literals cannot leak in.
 */
export function safeGitEnv(): Record<string, string> {
  return {
    PATH: defaultSafePath(),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: nullDevice(),
    GIT_NO_LAZY_FETCH: "1",
    LC_ALL: "C",
  };
}

/** Parse `git worktree list --porcelain -z` output into structured WorktreeInfo[]. */
export function parseWorktreesPorcelain(raw: string): WorktreeInfo[] {
  const tokens = raw.split("\0");
  const out: WorktreeInfo[] = [];
  let current: WorktreeInfo | null = null;

  for (const token of tokens) {
    if (token === "") {
      if (current) {
        out.push(current);
        current = null;
      }
      continue;
    }
    if (token.startsWith("worktree ")) {
      if (current) out.push(current);
      current = {
        path: token.slice("worktree ".length),
        head: "",
        branch: null,
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        pruneReason: null,
        isMain: out.length === 0,
      };
      continue;
    }
    if (!current) continue;
    if (token.startsWith("HEAD ")) {
      current.head = token.slice("HEAD ".length);
    } else if (token.startsWith("branch ")) {
      const ref = token.slice("branch ".length);
      current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    } else if (token === "detached") {
      current.detached = true;
    } else if (token === "bare") {
      current.bare = true;
    } else if (token === "locked" || token.startsWith("locked ")) {
      current.locked = true;
      current.lockReason = token.length > 7 ? token.slice(7).trim() : null;
    } else if (token === "prunable" || token.startsWith("prunable ")) {
      current.prunable = true;
      current.pruneReason = token.length > 9 ? token.slice(9).trim() : null;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Parse `git for-each-ref --format=%(HEAD)%00%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket) refs/heads`.
 */
export function parseBranchesForEachRef(raw: string): BranchInfo[] {
  const lines = raw.split(/\r\n|\r|\n/).filter((l) => l.length > 0);
  const out: BranchInfo[] = [];
  for (const line of lines) {
    const [headMark = "", name = "", upstream = "", track = ""] = line.split("\0");
    if (!name) continue;
    const aheadMatch = track.match(/ahead (\d+)/);
    const behindMatch = track.match(/behind (\d+)/);
    out.push({
      name,
      upstream: upstream || null,
      ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
      behind: behindMatch ? Number(behindMatch[1]) : 0,
      gone: track === "gone",
      current: headMark === "*",
    });
  }
  return out;
}

export async function runReadOnlyGit(root: string, argv: string[]): Promise<string | null> {
  let target: string;
  try {
    target = realpathSync(root);
  } catch {
    target = resolve(root);
  }
  const r = await run(
    ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", target, ...argv],
    { env: safeGitEnv(), timeoutMs: 10_000 },
  );
  if (r.missing || r.timedOut || r.aborted || r.code !== 0) return null;
  return Buffer.from(r.stdoutBytes).toString("utf8");
}

export async function listWorktrees(root: string): Promise<WorktreeInfo[] | null> {
  const raw = await runReadOnlyGit(root, ["worktree", "list", "--porcelain", "-z"]);
  if (raw === null) return null;
  return parseWorktreesPorcelain(raw);
}

export async function listBranches(root: string): Promise<BranchInfo[] | null> {
  const raw = await runReadOnlyGit(root, [
    "for-each-ref",
    "--format=%(HEAD)%00%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket)",
    "refs/heads",
  ]);
  if (raw === null) return null;
  return parseBranchesForEachRef(raw);
}

/** Count dirty entries (modified/untracked) in a repo without running filters or hooks. */
export async function countDirtyFiles(root: string): Promise<number | null> {
  const raw = await runReadOnlyGit(root, ["status", "--porcelain=v1", "-z"]);
  if (raw === null) return null;
  if (!raw) return 0;
  // In porcelain -z, entries are NUL-separated; renames consume 2 NUL tokens.
  const tokens = raw.split("\0");
  let count = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!t) continue;
    count++;
    if (t.startsWith("R") || t.startsWith("C")) i++;
  }
  return count;
}

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".venv",
  "__pycache__",
  ".next",
]);

/** Discover Git repository roots up to `maxDepth` below `baseDir` (skips symlinks). */
export function discoverGitRepos(baseDir: string, maxDepth = 3): string[] {
  const found: string[] = [];
  let root: string;
  try {
    root = realpathSync(baseDir);
  } catch {
    return found;
  }

  const visit = (dir: string, depth: number) => {
    if (existsSync(join(dir, ".git"))) {
      found.push(dir);
      return;
    }
    if (depth >= maxDepth) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
      const full = join(dir, name);
      try {
        const st = lstatSync(full);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
      } catch {
        continue;
      }
      visit(full, depth + 1);
    }
  };
  visit(root, 0);
  return found;
}
