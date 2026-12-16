import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { inspectWindowsAcl } from "../../core/acl.ts";
import { expandUser, loadConfig } from "../../core/config.ts";
import { openRawReadonly, verifySchema } from "../../core/db.ts";
import { isWindows } from "../../core/platform.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

/** 只读校验 DevKit SQLite 快照完整性和迁移校验和。 */
export async function verify(args: Args): Promise<Check[]> {
  const path = expandUser(args.path);
  let regular = false;
  try {
    regular = statSync(path).isFile() && !lstatSync(path).isSymbolicLink();
  } catch {}
  if (!regular)
    return [{ name: "backup", status: "ERROR", detail: "expected a regular snapshot file" }];
  const conn = openRawReadonly(realpathSync(path));
  try {
    verifySchema(conn);
    const rows = conn.query("PRAGMA integrity_check").all() as Record<string, unknown>[];
    if (rows.length !== 1 || Object.values(rows[0]!)[0] !== "ok") {
      return [{ name: "backup", status: "ERROR", detail: "integrity check failed" }];
    }
  } finally {
    conn.close();
  }
  const mode = statSync(path).mode & 0o777;
  let permissions: Check;
  if (isWindows()) {
    const acl = await inspectWindowsAcl(path);
    permissions = {
      name: "permissions",
      status: acl.status === "private" ? "OK" : acl.status === "broad" ? "WARN" : "INFO",
      detail: acl.detail,
    };
  } else {
    permissions = {
      name: "permissions",
      status: mode & 0o077 ? "WARN" : "OK",
      detail: `0o${mode.toString(8)}`,
    };
  }
  return [
    { name: "backup", status: "OK", detail: "SQLite integrity and migration checksums verified" },
    permissions,
  ];
}

/** 只读列出 DevKit 数据库旁的快照备份清单与基础校验状态。 */
export function listBackups(args: Args): Check[] {
  const configured =
    typeof args.dbPath === "string" && args.dbPath.length > 0
      ? args.dbPath
      : ((loadConfig().storage?.db_path as string | undefined) ??
        "~/.local/share/devkit/devkit.db");
  const dbPath = expandUser(configured);
  const dir = join(dirname(dbPath), "backups");
  let entries: string[];
  try {
    entries = readdirSync(dir)
      .filter((name) => name.endsWith(".db"))
      .sort()
      .reverse();
  } catch {
    return [{ name: "backups", status: "INFO", detail: `暂无快照备份 (${dir})` }];
  }
  if (entries.length === 0) {
    return [{ name: "backups", status: "INFO", detail: `暂无快照备份 (${dir})` }];
  }
  return entries.map((name) => {
    const full = join(dir, name);
    try {
      const st = statSync(full);
      const kb = Math.max(1, Math.round(st.size / 1024));
      const conn = openRawReadonly(realpathSync(full));
      try {
        verifySchema(conn);
      } finally {
        conn.close();
      }
      return {
        name,
        status: "OK",
        detail: `${kb} KiB · ${st.mtime.toISOString()} · schema verified`,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "verification failed";
      return {
        name,
        status: "WARN",
        detail: `无法校验快照 (${reason})`,
        hint: `可运行 devctl backup verify ${full} 查看详情`,
      };
    }
  });
}
