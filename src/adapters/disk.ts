/**
 * Read-only developer cache & disk footprint scanner (macOS / Linux).
 *
 * Uses `du -sk` via `core/runner.ts` with bounded timeout per target.
 * Purely diagnostic: never deletes or modifies any cache directory.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { isDir } from "../core/fs.ts";
import { run, which } from "../core/runner.ts";

export interface CacheFootprint {
  name: string;
  path: string;
  bytes: number;
  cleanupHint: string;
}

export interface CacheTarget {
  name: string;
  relPath: string;
  cleanupHint: string;
}

export const DEV_CACHE_TARGETS: readonly CacheTarget[] = [
  {
    name: "maven-repo",
    relPath: ".m2/repository",
    cleanupHint: "可按需清理旧版本依赖或运行 mvn dependency:purge-local-repository",
  },
  {
    name: "gradle-cache",
    relPath: ".gradle/caches",
    cleanupHint: "可停止 Gradle Daemon 后按需清理旧版本缓存",
  },
  { name: "uv-cache", relPath: ".cache/uv", cleanupHint: "uv cache clean" },
  { name: "bun-cache", relPath: ".bun/install/cache", cleanupHint: "bun pm cache rm" },
  { name: "npm-cache", relPath: ".npm", cleanupHint: "npm cache clean --force" },
  {
    name: "homebrew-cache",
    relPath: "Library/Caches/Homebrew",
    cleanupHint: "brew cleanup --prune=all",
  },
  {
    name: "jetbrains-cache",
    relPath: "Library/Caches/JetBrains",
    cleanupHint: "在 JetBrains IDE 中执行 Invalidate Caches 或清理旧版本目录",
  },
  {
    name: "xcode-derived",
    relPath: "Library/Developer/Xcode/DerivedData",
    cleanupHint: "关闭 Xcode 后可安全清理 DerivedData",
  },
  {
    name: "docker-data",
    relPath: "Library/Containers/com.docker.docker/Data",
    cleanupHint: "docker system df && docker system prune",
  },
  {
    name: "playwright-cache",
    relPath: "Library/Caches/ms-playwright",
    cleanupHint: "按需删除不再使用的旧浏览器版本目录",
  },
];

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function parseDuSkBytes(stdout: string): number | null {
  const first = stdout.trim().split(/\s+/)[0];
  if (!first) return null;
  const kb = Number(first);
  return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null;
}

export async function measureDirBytes(dir: string): Promise<number | null> {
  if (!isDir(dir) || !which("du")) return null;
  const res = await run(["du", "-sk", dir], { timeoutMs: 8000 });
  if (res.missing || res.timedOut || res.aborted || res.code !== 0) return null;
  return parseDuSkBytes(res.stdout);
}

export async function scanDevCaches(
  home = process.env.HOME || homedir(),
  targets: readonly CacheTarget[] = DEV_CACHE_TARGETS,
): Promise<CacheFootprint[]> {
  const existing = targets
    .map((t) => ({ ...t, full: join(home, t.relPath) }))
    .filter((t) => isDir(t.full));

  const measured = await Promise.all(
    existing.map(async (t) => {
      const bytes = await measureDirBytes(t.full);
      if (bytes === null) return null;
      return { name: t.name, path: t.full, bytes, cleanupHint: t.cleanupHint };
    }),
  );

  return measured.filter((x): x is CacheFootprint => x !== null).sort((a, b) => b.bytes - a.bytes);
}
