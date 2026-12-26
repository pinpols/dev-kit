/** Shared helpers and option factories for `devctl skills` command families. */
import { userInfo } from "node:os";
import { pathToFileURL } from "node:url";
import { type CommandSpec, flag, type OptionSpec, str } from "../cli/spec.ts";
import { expandUser } from "../core/config.ts";
import { Database } from "../core/db.ts";
import { openCommand } from "../core/platform.ts";
import type { Args } from "../core/policy.ts";
import { run as runCommand } from "../core/runner.ts";
import { exists } from "../modules/skills/pyutil.ts";

export const positive = { positive: true };

export const dbOpt = (): OptionSpec => str(["--db-path"], "dbPath");
export const jsonFlag = (help?: string): OptionSpec => flag(["--json"], "json", help);

export type AddSkillsCommand = (spec: CommandSpec) => void;

/** getpass.getuser(): environment first, then the password database. */
export function operatorName(value: string | undefined | null): string {
  if (value) return value;
  for (const name of ["LOGNAME", "USER", "LNAME", "USERNAME"]) {
    const found = process.env[name];
    if (found) return found;
  }
  try {
    return userInfo().username;
  } catch {
    return "unknown";
  }
}

/** `_database(args)`: read-only for list commands, otherwise the migrating writer. */
export async function withDatabase<T>(
  args: Args,
  fn: (db: Database | null) => T | Promise<T>,
): Promise<T> {
  if (args.reviewCommand === "list" || args.isolateCommand === "list") {
    const path = expandUser(args.dbPath);
    if (!exists(path)) return fn(null);
    const db = Database.openReadonly(path, { busyTimeoutMs: args.busyTimeoutMs });
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }
  const db = new Database(args.dbPath, { busyTimeoutMs: args.busyTimeoutMs }).open();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Open a local file or directory with the OS default application via core/runner.ts. */
export async function openWithSystem(path: string): Promise<boolean> {
  try {
    const res = await runCommand(openCommand(path), { timeoutMs: 10_000 });
    return res.code === 0;
  } catch {
    return false;
  }
}

/** Open an HTML report in the system default browser; failures are ignored. */
export async function openReport(path: string): Promise<void> {
  try {
    await runCommand(openCommand(pathToFileURL(path).href), { timeoutMs: 10_000 });
  } catch {
    /* webbrowser.open never raises for a missing browser */
  }
}
