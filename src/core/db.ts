/**
 * Minimal SQLite layer on bun:sqlite. No ORM. Same migration history, checksums,
 * PRAGMAs and failure semantics as the Python implementation (design §17.7).
 *
 * bun:sqlite autocommits each statement. Code that relied on Python's implicit
 * transactions must use `transaction()` explicitly.
 */
import { Database as BunDatabase } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import m001 from "../migrations/001_initial.sql" with { type: "text" };
import m002 from "../migrations/002_security_audit.sql" with { type: "text" };
import m003 from "../migrations/003_command_usage.sql" with { type: "text" };

export const MIGRATIONS: readonly string[] = [m001, m002, m003];

export class DatabaseError extends Error {}

export type Params = unknown[] | Record<string, unknown>;

export const checksum = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** Open an existing SQLite file strictly read-only without running migrations. */
export const openRawReadonly = (path: string): BunDatabase =>
  new BunDatabase(path, { readonly: true });

export class Database {
  readonly path: string;
  readonly busyTimeoutMs: number;
  journalMode = "";
  private db: BunDatabase | null = null;

  constructor(path: string, opts: { busyTimeoutMs?: number } = {}) {
    this.path = path;
    this.busyTimeoutMs = opts.busyTimeoutMs ?? 5000;
  }

  get conn(): BunDatabase {
    if (!this.db) throw new DatabaseError("database is not open");
    return this.db;
  }

  open(): this {
    if (this.db) return this;
    const parent = dirname(this.path);
    const created = !existsSync(parent);
    mkdirSync(parent, { recursive: true });
    if (created) {
      try {
        chmodSync(parent, 0o700);
      } catch {}
    }
    let isLink = false;
    try {
      isLink = lstatSync(this.path).isSymbolicLink();
    } catch {}
    if (isLink) throw new DatabaseError("refusing a symlink database");
    if (!existsSync(this.path)) {
      try {
        closeSync(openSync(this.path, "wx", 0o600));
      } catch (e: any) {
        if (e?.code !== "EEXIST") throw e;
      }
    }
    this.db = new BunDatabase(this.path, { strict: true });
    try {
      this.db.run("PRAGMA foreign_keys = ON");
      this.db.run(`PRAGMA busy_timeout = ${Math.trunc(this.busyTimeoutMs)}`);
      this.db.run("PRAGMA synchronous = FULL");
      this.applyMigrations();
      try {
        const row = this.db.query("PRAGMA journal_mode = WAL").get() as Record<string, unknown>;
        this.journalMode = String(Object.values(row)[0]);
      } catch {
        this.journalMode = "unknown";
      }
    } catch (e) {
      this.close();
      throw e;
    }
    return this;
  }

  /**
   * Read-only open for list commands (Python: sqlite3.connect(uri?mode=ro) +
   * verify_schema). Never creates, migrates or writes.
   */
  static openReadonly(path: string, opts: { busyTimeoutMs?: number } = {}): Database {
    const database = new Database(path, opts);
    const conn = new BunDatabase(resolve(path), { readonly: true, strict: true });
    database.db = conn;
    try {
      conn.run(`PRAGMA busy_timeout = ${Math.trunc(database.busyTimeoutMs)}`);
      verifySchema(conn);
    } catch (e) {
      database.close();
      throw e;
    }
    return database;
  }

  private applyMigrations(): void {
    const conn = this.conn;
    const existing = conn.query("SELECT name FROM sqlite_master WHERE type='table'").all() as {
      name: string;
    }[];
    if (existing.length && !existing.some((r) => r.name === "schema_migrations")) {
      throw new DatabaseError("unrecognized database");
    }
    const applied = new Map<number, string>();
    if (existing.length) {
      for (const r of conn
        .query("SELECT version, checksum FROM schema_migrations")
        .all() as any[]) {
        applied.set(r.version, r.checksum);
      }
    }
    const versions = [...applied.keys()].sort((a, b) => a - b);
    if (versions.some((v, i) => v !== i + 1) || applied.size > MIGRATIONS.length) {
      throw new DatabaseError("unknown or incomplete schema");
    }
    const scripts: string[] = [];
    MIGRATIONS.forEach((text, i) => {
      const version = i + 1;
      const digest = checksum(text);
      const have = applied.get(version);
      if (have !== undefined) {
        if (have !== digest) throw new DatabaseError("migration checksum changed");
        return;
      }
      scripts.push(
        text,
        `INSERT INTO schema_migrations VALUES(${version},datetime('now'),'${digest}');`,
      );
    });
    if (!scripts.length) return;
    if (existing.length) snapshot(conn, backupPath(this.path));
    try {
      conn.exec(
        [
          "BEGIN IMMEDIATE;",
          "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT NOT NULL);",
          ...scripts,
          "COMMIT;",
        ].join("\n"),
      );
    } catch {
      try {
        conn.exec("ROLLBACK");
      } catch {}
      throw new DatabaseError("schema migration failed");
    }
  }

  all<T = Record<string, any>>(sql: string, params: Params = []): T[] {
    return this.conn.query(sql).all(params as any) as T[];
  }

  get<T = Record<string, any>>(sql: string, params: Params = []): T | undefined {
    return (this.conn.query(sql).get(params as any) ?? undefined) as T | undefined;
  }

  run(sql: string, params: Params = []): { changes: number; lastInsertRowid: number | bigint } {
    return this.conn.query(sql).run(params as any);
  }

  exec(sql: string): void {
    this.conn.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    this.conn.exec("BEGIN");
    try {
      const out = fn();
      this.conn.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.conn.exec("ROLLBACK");
      } catch {}
      throw e;
    }
  }

  close(): void {
    if (this.db) {
      if (this.journalMode === "wal") {
        // Fold WAL cleanly on writer close so read-only startup doesn't see stale -wal files.
        try {
          this.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
        } catch {}
      }
      this.db.close();
      this.db = null;
    }
  }
}

/** Returns null when no path is configured or the database is unusable. */
export function openDatabase(
  path: string | null | undefined,
  opts: { busyTimeoutMs?: number } = {},
): Database | null {
  if (path == null) return null;
  try {
    return new Database(path, opts).open();
  } catch {
    return null;
  }
}

/** Accept only a prefix of the packaged migration history. */
export function verifySchema(conn: BunDatabase): void {
  const rows = conn
    .query("SELECT version, checksum FROM schema_migrations ORDER BY version")
    .all() as any[];
  if (!rows.length || rows.length > MIGRATIONS.length) throw new DatabaseError("unknown schema");
  rows.forEach((r, i) => {
    if (r.version !== i + 1 || r.checksum !== checksum(MIGRATIONS[i]!)) {
      throw new DatabaseError("snapshot migration mismatch");
    }
  });
}

/** Create a new private snapshot with VACUUM INTO. Never replaces an existing file. */
export function snapshot(source: BunDatabase, target: string): string {
  if (source.inTransaction) throw new Error("finish transaction before backup");
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  // VACUUM INTO itself refuses an existing target (even an empty one), so the
  // file cannot be reserved beforehand; it is tightened to 0600 right after.
  if (existsSync(target)) throw new Error("snapshot target already exists");
  try {
    source.run("VACUUM INTO ?", [target]);
    chmodSync(target, 0o600);
    const dest = new BunDatabase(target);
    try {
      const rows = dest.query("PRAGMA integrity_check").all() as any[];
      if (!(rows.length === 1 && Object.values(rows[0])[0] === "ok")) {
        throw new Error("snapshot integrity check failed");
      }
    } finally {
      dest.close();
    }
  } catch (e) {
    try {
      require("node:fs").unlinkSync(target);
    } catch {}
    throw e;
  }
  return target;
}

export function backupPath(path: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const name = basename(path);
  const rnd = Buffer.from(crypto.getRandomValues(new Uint8Array(4))).toString("hex");
  return join(dirname(path), "backups", `${name}-${stamp}-${rnd}.db`);
}
