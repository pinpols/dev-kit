import { Database as BunDatabase } from "bun:sqlite";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { expandUser } from "../../core/config.ts";
import { verifySchema } from "../../core/db.ts";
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
  const conn = new BunDatabase(realpathSync(path), { readonly: true });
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
  return [
    { name: "backup", status: "OK", detail: "SQLite integrity and migration checksums verified" },
    { name: "permissions", status: mode & 0o077 ? "WARN" : "OK", detail: `0o${mode.toString(8)}` },
  ];
}
