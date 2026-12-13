/** Local metadata only. Never fetch, run git status filters, or print remotes. */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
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
      env: {
        PATH: ":/bin:/usr/bin",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_NO_LAZY_FETCH: "1",
        LC_ALL: "C",
      },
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
