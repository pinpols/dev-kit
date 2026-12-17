/**
 * Read-only post-remediation verification for `skills isolate` and `skills unify`.
 *
 * Verifies:
 *   1. All ISOLATED records have intact quarantine payload + manifest, original
 *      path removed, and no residual copy with the same content_hash in active roots.
 *   2. No broken/dangling symlinks remain under configured Agent skill roots.
 */
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Database } from "../../core/db.ts";
import type { Check } from "../../core/status.ts";
import { discoverAssets, loadRoots } from "./inventory.ts";
import { listRecords } from "./isolation.ts";

export function verifySkillsRemediation(opts: {
  dbPath?: string;
  home?: string;
  extra?: string[];
  busyTimeoutMs?: number;
}): Check[] {
  const home = opts.home ?? (process.env.HOME || homedir());
  const rows: Check[] = [];

  // 1. Check active skill roots for broken/dangling symlinks
  const roots = loadRoots({ home, extra: opts.extra ?? [] });
  let brokenLinks = 0;
  let healthyLinks = 0;
  for (const r of roots) {
    let entries: string[];
    try {
      entries = readdirSync(r.path);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name.startsWith(".")) continue;
      const full = join(r.path, name);
      try {
        const st = lstatSync(full);
        if (st.isSymbolicLink()) {
          if (existsSync(full)) {
            healthyLinks++;
          } else {
            brokenLinks++;
            rows.push({
              name: `symlink:${r.agent}/${name}`,
              status: "WARN",
              detail: `失效软链: ${full}`,
              hint: "目标路径不存在，请核对主仓库或清理失效软链",
            });
          }
        }
      } catch {}
    }
  }

  if (brokenLinks === 0) {
    rows.push({
      name: "symlinks",
      status: "OK",
      detail: `已复核 ${roots.length} 个根目录，有效软链 ${healthyLinks} 条，无失效软链`,
    });
  }

  // 2. Check active ISOLATED records against filesystem and remaining active skills
  if (!opts.dbPath || !existsSync(opts.dbPath)) {
    rows.push({
      name: "isolation",
      status: "SKIP",
      detail: "未发现隔离记录数据库，跳过隔离复核",
    });
    return rows;
  }

  const db = Database.openReadonly(opts.dbPath, {
    busyTimeoutMs: opts.busyTimeoutMs ?? 5000,
  });
  let isolated: ReturnType<typeof listRecords>;
  try {
    isolated = listRecords(db).filter((r) => r.status === "ISOLATED");
  } finally {
    db.close();
  }

  if (isolated.length === 0) {
    rows.push({
      name: "isolation",
      status: "OK",
      detail: "当前无处于隔离状态的记录",
    });
    return rows;
  }

  const [activeInventory] = discoverAssets(roots);
  const activeHashes = new Map<string, string[]>();
  for (const asset of activeInventory) {
    if (!asset.content_hash) continue;
    const paths = activeHashes.get(asset.content_hash) ?? [];
    paths.push(asset.canonical_path);
    activeHashes.set(asset.content_hash, paths);
  }

  for (const rec of isolated) {
    const manifestOk = existsSync(rec.manifest_path);
    const payloadOk = existsSync(rec.quarantine_path);
    const origGone = !existsSync(rec.original_path);
    const residuals = rec.content_hash ? (activeHashes.get(rec.content_hash) ?? []) : [];

    if (!manifestOk || !payloadOk) {
      rows.push({
        name: `isolated:${rec.isolation_id}`,
        status: "ERROR",
        detail: `隔离记录不完整（manifest=${manifestOk ? "ok" : "missing"}, payload=${payloadOk ? "ok" : "missing"}）`,
        hint: "请检查隔离区目录是否被外部改动",
      });
    } else if (!origGone) {
      rows.push({
        name: `isolated:${rec.isolation_id}`,
        status: "WARN",
        detail: `原路径重新出现文件: ${rec.original_path}`,
        hint: "可能被外部工具重新安装或恢复，请重新扫描复核",
      });
    } else if (residuals.length > 0) {
      rows.push({
        name: `isolated:${rec.isolation_id}`,
        status: "WARN",
        detail: `其他 Agent 目录仍存在同内容副本 (${residuals.length} 处): ${residuals[0]}`,
        hint: "建议对其余副本同步执行隔离或清理",
      });
    } else {
      rows.push({
        name: `isolated:${rec.isolation_id}`,
        status: "OK",
        detail: `隔离完整且无同内容残留（${rec.asset_id}）`,
      });
    }
  }

  return rows;
}
