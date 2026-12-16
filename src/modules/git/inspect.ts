/** Local metadata only. Never fetch, run git status filters, or print remotes. */
import { existsSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  countDirtyFiles,
  discoverGitRepos,
  listBranches,
  listWorktrees,
  safeGitEnv,
} from "../../adapters/git.ts";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import { run } from "../../core/runner.ts";
import type { Check } from "../../core/status.ts";

/** 统计工作树和本地分支相对本地上游引用的差异，不访问远端。 */
export async function repository(args: Args): Promise<Check[]> {
  const expanded = expandUser(args.root);
  let root: string;
  try {
    root = realpathSync(expanded);
  } catch {
    root = resolve(expanded);
  }
  const read = async (...argv: string[]): Promise<string | null> => {
    const r = await run(["git", "--no-optional-locks", "-C", root, ...argv], {
      env: safeGitEnv(),
      timeoutMs: 10_000,
    });
    if (r.missing || r.timedOut || r.aborted || r.code !== 0) return null;
    return Buffer.from(r.stdoutBytes).toString("latin1");
  };
  const treesOut = await read("worktree", "list", "--porcelain", "-z");
  const refsOut =
    treesOut === null
      ? null
      : await read(
          "for-each-ref",
          "--format=%(upstream)%00%(upstream:track,nobracket)",
          "refs/heads",
        );
  if (treesOut === null || refsOut === null) {
    return [{ name: "git", status: "ERROR", detail: "无法读取本地 Git 仓库" }];
  }
  const trees = treesOut.split("\0");
  const lines = refsOut.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  const refs = lines.map((row) => {
    if (row.startsWith("\0")) return "none";
    const i = row.indexOf("\0");
    return i < 0 ? "" : row.slice(i + 1);
  });
  const ahead = refs.filter((r) => r.includes("ahead")).length;
  const behind = refs.filter((r) => r.includes("behind")).length;
  const unknown = refs.filter((r) => r === "gone" || r === "none").length;
  const branches = refs.length;
  return [
    {
      name: "worktrees",
      status: "OK",
      detail: String(trees.filter((x) => x.startsWith("worktree ")).length),
    },
    {
      name: "branches",
      status: ahead || behind || unknown ? "WARN" : branches ? "OK" : "SKIP",
      detail: `local=${branches} ahead=${ahead} behind=${behind} missing=${unknown} (local refs only)`,
    },
  ];
}

/** 列出本地仓库全部 worktree 归属、分支及锁定/可清理异常（只读不改仓库）。 */
export async function worktrees(args: Args): Promise<Check[]> {
  const root = expandUser(args.root);
  const items = await listWorktrees(root);
  if (items === null) {
    return [{ name: "git", status: "ERROR", detail: "无法读取本地 Git 仓库" }];
  }
  if (items.length === 0) {
    return [{ name: "worktrees", status: "SKIP", detail: "未发现 worktree" }];
  }
  return items.map((wt) => {
    const label = wt.isMain ? `${basename(wt.path)} (main)` : basename(wt.path);
    const ref = wt.bare
      ? "bare"
      : wt.detached
        ? `detached@${wt.head.slice(0, 7)}`
        : (wt.branch ?? "?");
    const flags: string[] = [];
    if (wt.locked) flags.push(wt.lockReason ? `locked:${wt.lockReason}` : "locked");
    if (wt.prunable) flags.push(wt.pruneReason ? `prunable:${wt.pruneReason}` : "prunable");
    const status = wt.prunable || wt.locked || wt.detached ? "WARN" : "OK";
    const hint = wt.prunable
      ? "目标目录已缺失，确认后可运行 git worktree prune 清理失效元数据"
      : wt.detached
        ? "处于游离 HEAD，建议确认是否需要切回分支或清理临时 worktree"
        : undefined;
    const detail = `${ref} · ${wt.path}${flags.length ? ` [${flags.join(", ")}]` : ""}`;
    return hint ? { name: label, status, detail, hint } : { name: label, status, detail };
  });
}

/** 列出本地分支与本地上游引用差异（不 fetch，不访问远端）。 */
export async function branches(args: Args): Promise<Check[]> {
  const root = expandUser(args.root);
  const items = await listBranches(root);
  if (items === null) {
    return [{ name: "git", status: "ERROR", detail: "无法读取本地 Git 仓库" }];
  }
  if (items.length === 0) {
    return [{ name: "branches", status: "SKIP", detail: "尚无本地分支" }];
  }
  return items.map((br) => {
    const prefix = br.current ? "* " : "";
    const parts: string[] = [];
    if (br.upstream) parts.push(`→ ${br.upstream}`);
    else parts.push("无上游引用");
    if (br.ahead > 0) parts.push(`ahead ${br.ahead}`);
    if (br.behind > 0) parts.push(`behind ${br.behind}`);
    if (br.gone) parts.push("upstream gone");

    const warn = br.gone || br.ahead > 0 || br.behind > 0 || !br.upstream;
    const hint = br.gone
      ? "远端跟踪分支已删除，确认合并后可手动清理本地分支"
      : br.ahead > 0
        ? "存在未推送的本地提交"
        : undefined;
    const detail = `${prefix}${parts.join(" · ")}`;
    return hint
      ? { name: br.name, status: warn ? "WARN" : "OK", detail, hint }
      : { name: br.name, status: warn ? "WARN" : "OK", detail };
  });
}

/** 扫描根目录下全部 Git 仓库，汇总未提交改动、未推送分支与失效 worktree。 */
export async function overview(args: Args): Promise<Check[]> {
  const base = expandUser(args.root);
  const repos = discoverGitRepos(base, 3);
  if (repos.length === 0) {
    return [{ name: "git", status: "SKIP", detail: `未在 ${base} 下发现 Git 仓库` }];
  }

  const rows: Check[] = [];
  for (const repo of repos) {
    const [wts, brs, dirty] = await Promise.all([
      listWorktrees(repo),
      listBranches(repo),
      countDirtyFiles(repo),
    ]);
    const name = basename(repo);
    if (!wts || !brs) {
      rows.push({ name, status: "ERROR", detail: `无法读取仓库 ${repo}` });
      continue;
    }
    const current = brs.find((b) => b.current)?.name ?? "detached";
    const ahead = brs.filter((b) => b.ahead > 0).length;
    const behind = brs.filter((b) => b.behind > 0).length;
    const gone = brs.filter((b) => b.gone).length;
    const prunable = wts.filter((w) => w.prunable).length;

    const issues: string[] = [];
    if (dirty && dirty > 0) issues.push(`未提交 ${dirty}`);
    if (ahead > 0) issues.push(`未推送分支 ${ahead}`);
    if (behind > 0) issues.push(`落后 ${behind}`);
    if (gone > 0) issues.push(`远端已删 ${gone}`);
    if (prunable > 0) issues.push(`失效 worktree ${prunable}`);

    const status = issues.length > 0 ? "WARN" : "OK";
    const meta = [
      current,
      wts.length > 1 ? `wt=${wts.length}` : "",
      issues.length > 0 ? issues.join(" · ") : "clean",
    ]
      .filter(Boolean)
      .join(" · ");
    const hint =
      prunable > 0
        ? `cd ${repo} && git worktree prune`
        : ahead > 0
          ? `cd ${repo} && git status`
          : undefined;
    rows.push(hint ? { name, status, detail: meta, hint } : { name, status, detail: meta });
  }
  return rows;
}

const UNMERGED_CODES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

const IN_PROGRESS_MARKERS: ReadonlyArray<[string, string]> = [
  ["MERGE_HEAD", "merge"],
  ["REBASE_HEAD", "rebase"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase/am"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
];

/** 只读检查仓库中是否存在进行中的合并/变基操作或未解决冲突文件。 */
export async function conflicts(args: Args): Promise<Check[]> {
  const expanded = expandUser(args.root);
  let root: string;
  try {
    root = realpathSync(expanded);
  } catch {
    root = resolve(expanded);
  }
  const gitDirRes = await run(
    ["git", "--no-optional-locks", "-C", root, "rev-parse", "--git-dir"],
    { env: safeGitEnv(), timeoutMs: 10_000 },
  );
  if (gitDirRes.missing || gitDirRes.timedOut || gitDirRes.aborted || gitDirRes.code !== 0) {
    return [{ name: "git", status: "ERROR", detail: "无法读取本地 Git 仓库" }];
  }
  const rawGitDir = gitDirRes.stdout.trim();
  const gitDir = isAbsolute(rawGitDir) ? rawGitDir : resolve(root, rawGitDir);

  const ops = new Set<string>();
  for (const [marker, label] of IN_PROGRESS_MARKERS) {
    if (existsSync(join(gitDir, marker))) ops.add(label);
  }

  const statusRes = await run(
    ["git", "--no-optional-locks", "-C", root, "status", "--porcelain=v1", "-uall"],
    { env: safeGitEnv(), timeoutMs: 10_000 },
  );
  if (statusRes.missing || statusRes.timedOut || statusRes.aborted || statusRes.code !== 0) {
    return [{ name: "git", status: "ERROR", detail: "无法读取 Git 状态" }];
  }

  const unmerged: string[] = [];
  for (const line of statusRes.stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const code = line.slice(0, 2);
    if (UNMERGED_CODES.has(code)) {
      unmerged.push(`${code} ${line.slice(3)}`);
    }
  }

  const rows: Check[] = [];
  if (ops.size > 0) {
    const list = [...ops].join(", ");
    rows.push({
      name: "in-progress",
      status: "WARN",
      detail: `存在进行中的操作: ${list}`,
      hint: "请先完成或中止当前合并/变基后再切换分支或清理",
    });
  }
  if (unmerged.length > 0) {
    const shown = unmerged.slice(0, 20);
    for (const item of shown) {
      rows.push({
        name: "conflict",
        status: "WARN",
        detail: item,
        hint: "解决冲突后执行 git add 并继续提交",
      });
    }
    if (unmerged.length > shown.length) {
      rows.push({
        name: "conflict-summary",
        status: "WARN",
        detail: `共 ${unmerged.length} 个未合并冲突文件（已显示前 ${shown.length} 项）`,
      });
    }
  }
  if (rows.length === 0) {
    return [{ name: "conflicts", status: "OK", detail: "无进行中合并/变基，无未解决冲突文件" }];
  }
  return rows;
}
