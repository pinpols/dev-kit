/**
 * Offline, read-only multi-Agent Skill collision & drift detector.
 *
 * Groups skills discovered across all configured roots by skill directory name
 * and distinguishes:
 *   - aligned (same realpath across roots -> auto-deduped by Agents)
 *   - duplicate (distinct physical directories with identical tree hash)
 *   - drifted (distinct physical directories with divergent content + mtime)
 *
 * Unreadable roots always emit WARN so incomplete inspection is never reported OK.
 */
import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Check } from "../../core/status.ts";
import { fingerprintTree } from "./inventory-fingerprint.ts";
import { type AgentRoot, loadRoots } from "./inventory-roots.ts";
import { exists, isDir, isFile } from "./pyutil.ts";

export interface CollisionOccurrence {
  agent: string;
  root: string;
  entryPath: string;
  realPath: string;
  isSymlink: boolean;
  contentHash: string | null;
  fingerprintStatus: string;
  mtimeMs: number;
}

export interface SkillCollision {
  name: string;
  kind: "aligned" | "duplicate" | "drifted";
  occurrences: CollisionOccurrence[];
}

export interface UnreadableSkillRoot {
  agent: string;
  path: string;
  error: string;
}

function latestMtimeMs(dir: string): number {
  let latest = 0;
  try {
    latest = statSync(dir).mtimeMs;
    const skillMd = join(dir, "SKILL.md");
    if (isFile(skillMd)) latest = Math.max(latest, statSync(skillMd).mtimeMs);
  } catch {}
  return latest;
}

function fmtDate(ms: number): string {
  if (!ms) return "unknown";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function scanSkillCollisions(
  opts: { roots?: AgentRoot[]; extra?: string[]; full?: boolean; home?: string } = {},
): { collisions: SkillCollision[]; unreadable: UnreadableSkillRoot[] } {
  const roots = opts.roots ?? loadRoots({ extra: opts.extra, full: opts.full, home: opts.home });
  const byName = new Map<string, CollisionOccurrence[]>();
  const seenEntries = new Set<string>();
  const unreadable: UnreadableSkillRoot[] = [];

  for (const root of roots) {
    let rootStat: ReturnType<typeof lstatSync>;
    try {
      rootStat = lstatSync(root.path);
    } catch (exc) {
      const code = (exc as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      unreadable.push({ agent: root.agent, path: root.path, error: code ?? "STAT_ERROR" });
      continue;
    }
    if (rootStat.isSymbolicLink() && !exists(root.path)) continue;
    if (!isDir(root.path)) continue;

    let names: string[];
    try {
      names = readdirSync(root.path).sort();
    } catch (exc) {
      unreadable.push({
        agent: root.agent,
        path: root.path,
        error: (exc as NodeJS.ErrnoException)?.code ?? "READ_ERROR",
      });
      continue;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const entryPath = join(root.path, name);
      const entryKey = `${root.agent}\0${entryPath}`;
      if (seenEntries.has(entryKey)) continue;
      seenEntries.add(entryKey);

      let entryStat: ReturnType<typeof lstatSync>;
      try {
        entryStat = lstatSync(entryPath);
      } catch (exc) {
        const code = (exc as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        unreadable.push({ agent: root.agent, path: entryPath, error: code ?? "STAT_ERROR" });
        continue;
      }
      const link = entryStat.isSymbolicLink();
      let realPath: string;
      try {
        realPath = realpathSync(entryPath);
        if (!lstatSync(realPath).isDirectory()) continue;
      } catch (exc) {
        const code = (exc as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") continue;
        unreadable.push({ agent: root.agent, path: entryPath, error: code ?? "REALPATH_ERROR" });
        continue;
      }
      let skillMdStat: ReturnType<typeof statSync>;
      try {
        skillMdStat = statSync(join(realPath, "SKILL.md"));
      } catch (exc) {
        const code = (exc as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        unreadable.push({ agent: root.agent, path: entryPath, error: code ?? "READ_ERROR" });
        continue;
      }
      if (!skillMdStat.isFile()) continue;

      const list = byName.get(name) ?? [];
      list.push({
        agent: root.agent,
        root: root.path,
        entryPath,
        realPath,
        isSymlink: link,
        contentHash: null,
        fingerprintStatus: "UNCHECKED",
        mtimeMs: latestMtimeMs(realPath),
      });
      byName.set(name, list);
    }
  }

  const hashCache = new Map<string, [string | null, string]>();
  const getHash = (dir: string): [string | null, string] => {
    const hit = hashCache.get(dir);
    if (hit) return hit;
    const [h, st] = fingerprintTree(dir);
    const val: [string | null, string] = [h, st];
    hashCache.set(dir, val);
    return val;
  };

  const collisions: SkillCollision[] = [];
  for (const [name, list] of [...byName.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < 2) continue;
    const uniqueReals = new Set(list.map((o) => o.realPath));
    if (uniqueReals.size === 1) {
      collisions.push({ name, kind: "aligned", occurrences: list });
      continue;
    }
    const hashes = new Set<string>();
    let allOk = true;
    for (const occ of list) {
      const [h, st] = getHash(occ.realPath);
      occ.contentHash = h;
      occ.fingerprintStatus = st;
      if (st !== "OK" || !h) allOk = false;
      else hashes.add(h);
    }
    const kind: SkillCollision["kind"] = allOk && hashes.size === 1 ? "duplicate" : "drifted";
    collisions.push({ name, kind, occurrences: list });
  }
  return { collisions, unreadable };
}

export function findSkillCollisions(
  opts: { roots?: AgentRoot[]; extra?: string[]; full?: boolean; home?: string } = {},
): SkillCollision[] {
  return scanSkillCollisions(opts).collisions;
}

export function inspectSkillCollisions(
  opts: { roots?: AgentRoot[]; extra?: string[]; full?: boolean; home?: string } = {},
): Check[] {
  const { collisions: all, unreadable } = scanSkillCollisions(opts);
  const aligned = all.filter((c) => c.kind === "aligned");
  const duplicates = all.filter((c) => c.kind === "duplicate");
  const drifted = all.filter((c) => c.kind === "drifted");

  const hasWarn = drifted.length > 0 || duplicates.length > 0 || unreadable.length > 0;
  const checks: Check[] = [
    {
      name: "skills-collisions",
      status: hasWarn ? "WARN" : "OK",
      detail: !hasWarn
        ? `无同名冲突（${aligned.length} 个跨端共享 Skill 已通过软链对齐同一真实路径）`
        : `发现 ${drifted.length} 个内容漂移 · ${duplicates.length} 个重复物理副本 · ${unreadable.length} 个不可读路径（另有 ${aligned.length} 个已软链对齐）；重复副本可用 devctl skills unify check 预演收敛`,
    },
  ];

  for (const u of unreadable) {
    checks.push({
      name: `unreadable:${u.agent}`,
      status: "WARN",
      detail: `Skill 路径无权读取（${u.error}），碰撞检测不完整: ${u.path}`,
    });
  }

  for (const c of drifted) {
    const byReal = new Map<string, CollisionOccurrence>();
    for (const o of c.occurrences) {
      if (!byReal.has(o.realPath)) byReal.set(o.realPath, o);
    }
    const parts = [...byReal.values()]
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map(
        (o) =>
          `${o.agent}(${basename(o.root)}): ${o.realPath} [${fmtDate(o.mtimeMs)}, ${o.contentHash ? o.contentHash.slice(0, 8) : o.fingerprintStatus}]`,
      );
    checks.push({
      name: `drift:${c.name}`,
      status: "WARN",
      detail: `内容漂移（${byReal.size} 份不同物理副本）→ ${parts.join(" | ")}`,
    });
  }

  for (const c of duplicates) {
    const byReal = new Map<string, CollisionOccurrence>();
    for (const o of c.occurrences) {
      if (!byReal.has(o.realPath)) byReal.set(o.realPath, o);
    }
    const paths = [...byReal.values()].map((o) => `${o.agent}:${o.entryPath}`);
    checks.push({
      name: `duplicate:${c.name}`,
      status: "WARN",
      detail: `同内容重复副本（${byReal.size} 份独立目录，可收敛为软链）→ ${paths.join(" | ")}`,
    });
  }

  return checks;
}
