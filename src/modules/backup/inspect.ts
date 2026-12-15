import { lstatSync, realpathSync, statSync } from "node:fs";
import { expandUser } from "../../core/config.ts";
import { openRawReadonly, verifySchema } from "../../core/db.ts";
import { isWindows } from "../../core/platform.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

/** 只读校验 DevKit SQLite 快照完整性和迁移校验和。 */
export function verify(args: Args): Check[] {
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
  const permissions: Check = isWindows()
    ? {
        name: "permissions",
        // libuv fabricates 0o666 on Windows; an ACL-backed file cannot be
        // judged from mode bits, so neither OK nor WARN would be truthful.
        status: "INFO",
        detail: "Windows 使用 ACL，POSIX 权限位未校验",
      }
    : {
        name: "permissions",
        status: mode & 0o077 ? "WARN" : "OK",
        detail: `0o${mode.toString(8)}`,
      };
  return [
    { name: "backup", status: "OK", detail: "SQLite integrity and migration checksums verified" },
    permissions,
  ];
}
