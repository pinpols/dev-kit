import { Database as BunDatabase } from "bun:sqlite";
import { existsSync, lstatSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { snapshot, verifySchema } from "./db.ts";

export { backupPath, snapshot } from "./db.ts";

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Never creates or migrates a database implicitly. */
export function check(path: string): string {
  if (!isFile(path)) return "not initialized";
  const db = new BunDatabase(resolve(path), { readonly: true });
  try {
    db.run("PRAGMA busy_timeout = 5000");
    return (db.query("PRAGMA quick_check").all() as any[])
      .map((r) => String(Object.values(r)[0]))
      .join("; ");
  } finally {
    db.close();
  }
}

/** Restore to a fresh path only, never replace a live database. */
export function restore(source: string, target: string, opts: { confirmed: boolean }): string {
  let exists = existsSync(target);
  try {
    lstatSync(target);
    exists = true;
  } catch {}
  if (!opts.confirmed || exists) throw new Error("confirmation and a new destination required");
  const conn = new BunDatabase(resolve(source), { readonly: true });
  try {
    verifySchema(conn);
    return snapshot(conn, target);
  } finally {
    conn.close();
  }
}
