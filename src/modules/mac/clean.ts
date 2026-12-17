/**
 * Conservative, allowlisted regenerable developer cache cleaner (`devctl mac clean`).
 *
 * Security invariants:
 *   - Only operates on an explicit allowlist of regenerable cache directories under `$HOME`.
 *   - Every target path is validated by `assertSafeWritePath(..., { home, allowedRoots: [home] })`.
 *   - Refuses to delete symlinks (prevents symlink-swap attacks).
 *   - Always requires explicit `--yes` via `core/policy.ts` (`mutates: true, requiresYes: true`).
 */
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { throwIfAborted } from "../../core/interrupt.ts";
import { assertSafeWritePath } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

export const CLEAN_TARGETS = ["bun", "npm", "pip", "uv", "homebrew", "all"] as const;
export type CleanTarget = (typeof CLEAN_TARGETS)[number];

const CACHE_ALLOWLIST: Readonly<Record<Exclude<CleanTarget, "all">, readonly string[]>> = {
  bun: [".bun/install/cache"],
  npm: [".npm/_cacache"],
  pip: ["Library/Caches/pip", ".cache/pip"],
  uv: [".cache/uv"],
  homebrew: ["Library/Caches/Homebrew", ".cache/Homebrew"],
};

export function resolveCacheTargets(
  target: CleanTarget,
  home = process.env.HOME || homedir(),
): Array<{ group: string; path: string }> {
  const groups: Array<Exclude<CleanTarget, "all">> =
    target === "all" ? ["bun", "npm", "pip", "uv", "homebrew"] : [target];
  const out: Array<{ group: string; path: string }> = [];
  for (const g of groups) {
    for (const rel of CACHE_ALLOWLIST[g]) {
      out.push({ group: g, path: join(home, rel) });
    }
  }
  return out;
}

function measureDirBytes(dir: string, depth = 0): number {
  if (depth > 8) return 0;
  let total = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const full = join(dir, name);
    try {
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) total += measureDirBytes(full, depth + 1);
      else if (st.isFile()) total += st.size;
    } catch {}
  }
  return total;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 只读预演白名单内可再生缓存的可释放体积，不执行任何删除。 */
export function previewCleanCaches(target: CleanTarget, opts: { home?: string } = {}): Check[] {
  const home = opts.home ?? (process.env.HOME || homedir());
  const candidates = resolveCacheTargets(target, home);
  const rows: Check[] = [];
  let totalReclaimable = 0;

  for (const item of candidates) {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(item.path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
        rows.push({ name: item.group, status: "SKIP", detail: `不存在: ${item.path}` });
        continue;
      }
      rows.push({ name: item.group, status: "ERROR", detail: `无法访问: ${item.path}` });
      continue;
    }

    if (st.isSymbolicLink()) {
      rows.push({
        name: item.group,
        status: "WARN",
        detail: `跳过软链接缓存目录: ${item.path}`,
        hint: "实际执行时同样会跳过软链接目录",
      });
      continue;
    }

    if (!st.isDirectory()) {
      rows.push({ name: item.group, status: "SKIP", detail: `非目录: ${item.path}` });
      continue;
    }

    const bytes = measureDirBytes(item.path);
    totalReclaimable += bytes;
    rows.push({
      name: item.group,
      status: bytes > 0 ? "INFO" : "OK",
      detail:
        bytes > 0 ? `预计可释放 ${formatBytes(bytes)} (${item.path})` : `已为空 (${item.path})`,
    });
  }

  rows.push({
    name: "summary",
    status: "INFO",
    detail:
      totalReclaimable > 0
        ? `合计预计可释放 ${formatBytes(totalReclaimable)}；确认无误后执行 devctl mac clean --target ${target} --yes`
        : "无可释放缓存",
  });
  return rows;
}

/** 保守清理白名单内的可再生开发缓存目录（仅在 --yes 授权后执行）。 */
export function cleanCaches(
  target: CleanTarget,
  opts: { home?: string; signal?: AbortSignal } = {},
): Check[] {
  const home = opts.home ?? (process.env.HOME || homedir());
  const candidates = resolveCacheTargets(target, home);
  const rows: Check[] = [];

  for (const item of candidates) {
    throwIfAborted(opts.signal);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(item.path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
        rows.push({ name: `${item.group}`, status: "SKIP", detail: `不存在: ${item.path}` });
        continue;
      }
      rows.push({ name: `${item.group}`, status: "ERROR", detail: `无法访问: ${item.path}` });
      continue;
    }

    if (st.isSymbolicLink()) {
      rows.push({
        name: `${item.group}`,
        status: "WARN",
        detail: `跳过软链接缓存目录: ${item.path}`,
        hint: "为防止误删外部目标，软链接目录不会被自动清理",
      });
      continue;
    }

    if (!st.isDirectory()) {
      rows.push({ name: `${item.group}`, status: "SKIP", detail: `非目录: ${item.path}` });
      continue;
    }

    assertSafeWritePath(item.path, { home, allowedRoots: [home] });
    const before = measureDirBytes(item.path);
    if (before === 0) {
      rows.push({ name: `${item.group}`, status: "OK", detail: `已为空 (${item.path})` });
      continue;
    }

    try {
      rmSync(item.path, { recursive: true, force: true });
      rows.push({
        name: `${item.group}`,
        status: "OK",
        detail: `已释放 ${formatBytes(before)} (${item.path})`,
      });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code ?? "ERR";
      rows.push({
        name: `${item.group}`,
        status: "ERROR",
        detail: `清理失败 (${code}): ${item.path}`,
        hint: "可能有进程正占用缓存文件，请关闭相关工具后重试",
      });
    }
  }

  return rows;
}
