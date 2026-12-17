/**
 * Offline, read-only multi-runtime health auditor (Node, Bun, Python, uv, npm, pnpm).
 *
 * Surfaces installed versions, resolved binary paths, and PATH shadowing/duplicate
 * installations without touching the network or modifying environments.
 */
import { run, which } from "../../core/runner.ts";
import type { Check } from "../../core/status.ts";
import { inspectPath } from "./inspect.ts";

export const RUNTIMES = ["node", "bun", "npm", "pnpm", "python3", "uv", "pip3"] as const;

export async function inspectRuntimes(): Promise<Check[]> {
  const pathChecks = inspectPath(RUNTIMES, false);
  const pathMap = new Map(pathChecks.map((c) => [c.name, c]));
  const rows: Check[] = [];

  for (const name of RUNTIMES) {
    const exe = which(name);
    if (!exe) {
      rows.push({ name, status: "SKIP", detail: "未在 PATH 中检测到" });
      continue;
    }
    const ver = await run([exe, "--version"], { timeoutMs: 3000 });
    const versionLine =
      !ver.missing && !ver.timedOut && !ver.aborted && ver.code === 0
        ? ((ver.stdout || ver.stderr)
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean)
            ?.slice(0, 48) ?? "version unknown")
        : "version unknown";

    const pc = pathMap.get(name);
    const hasConflict = pc?.status === "WARN";
    rows.push(
      hasConflict
        ? {
            name,
            status: "WARN",
            detail: `${versionLine} · ${exe}（存在多版本 PATH 遮蔽）`,
            hint: "可运行 devctl package duplicates 查看重复安装位置",
          }
        : {
            name,
            status: "OK",
            detail: `${versionLine} · ${exe}`,
          },
    );
  }
  return rows;
}
