/**
 * Minimal SQLite layer on bun:sqlite. No ORM. Same migration history, checksums,
 * PRAGMAs and failure semantics as the Python implementation (design §17.7).
 *
 * bun:sqlite autocommits each statement. Code that relied on Python's implicit
 * transactions must use `transaction()` explicitly.
 */
import { Database as BunDatabase, constants as sqliteConstants } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  existsSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import m001 from "../migrations/001_initial.sql" with { type: "text" };
import m002 from "../migrations/002_security_audit.sql" with { type: "text" };
import m003 from "../migrations/003_command_usage.sql" with { type: "text" };

export const MIGRATIONS: readonly string[] = [m001, m002, m003];

export type DatabaseErrorReason =
  "missing" | "permission" | "corrupt" | "wal_unavailable" | "schema" | "other";

export class DatabaseError extends Error {
  readonly reason: DatabaseErrorReason;

  constructor(message: string, reason: DatabaseErrorReason = "other") {
    super(message);
    this.name = "DatabaseError";
    this.reason = reason;
  }
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");

const errorCode = (error: unknown): string => String((error as { code?: unknown })?.code ?? "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function readHeader(path: string): Buffer | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(100);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytes);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

function isWalHeader(header: Buffer | null): boolean {
  return Boolean(
    header &&
      header.length >= 20 &&
      header.subarray(0, 16).equals(SQLITE_HEADER) &&
      header[18] === 2 &&
      header[19] === 2,
  );
}

function corruptDatabaseError(): DatabaseError {
  return new DatabaseError("database file is corrupted or not a valid SQLite database", "corrupt");
}

function walUnavailableError(detail?: string): DatabaseError {
  return new DatabaseError(
    detail ??
      "WAL auxiliary files are unavailable for read-only database access; provide a checkpointed .db or keep -wal/-shm available",
    "wal_unavailable",
  );
}

function classifyReadonlyFailure(error: unknown, walMode: boolean): DatabaseError {
  if (error instanceof DatabaseError) return error;
  const code = errorCode(error);
  const message = errorMessage(error);
  if (
    code === "SQLITE_NOTADB" ||
    code === "SQLITE_CORRUPT" ||
    /not a database|malformed/i.test(message)
  ) {
    return corruptDatabaseError();
  }
  if (code === "SQLITE_PERM" || code === "SQLITE_AUTH") {
    return new DatabaseError("database file is not readable: permission denied", "permission");
  }
  if (code === "SQLITE_CANTOPEN" && walMode) {
    return walUnavailableError();
  }
  if (code === "SQLITE_CANTOPEN") {
    return new DatabaseError(
      "cannot open database file read-only (check path and permissions)",
      "permission",
    );
  }
  return new DatabaseError(`cannot open database read-only (${code || message})`);
}

function assertReadableDatabaseFile(abs: string): void {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(abs);
  } catch (e) {
    const code = errorCode(e);
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new DatabaseError("database file does not exist", "missing");
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new DatabaseError("database file is not readable: permission denied", "permission");
    }
    throw new DatabaseError(`cannot access database file: ${errorMessage(e)}`);
  }
  if (!stat.isFile()) {
    throw new DatabaseError("database path is not a regular file", "corrupt");
  }
  try {
    accessSync(abs, fsConstants.R_OK);
  } catch (e) {
    const code = errorCode(e);
    if (code === "ENOENT") throw new DatabaseError("database file does not exist", "missing");
    if (code === "EACCES" || code === "EPERM") {
      throw new DatabaseError("database file is not readable: permission denied", "permission");
    }
    throw new DatabaseError(`cannot access database file: ${errorMessage(e)}`);
  }
}

function openVerifiedReadonly(target: string, timeout: string, uri = false): BunDatabase {
  // Bun's bundled SQLite on Linux/Windows does not enable URI filenames by
  // default; immutable=1 only works when SQLITE_OPEN_URI is passed explicitly
  // (macOS system SQLite happens to enable it at compile time).
  const conn = uri
    ? new BunDatabase(
        target,
        sqliteConstants.SQLITE_OPEN_READONLY | sqliteConstants.SQLITE_OPEN_URI,
      )
    : new BunDatabase(target, { readonly: true, strict: true });
  try {
    conn.run(timeout);
    verifySchema(conn);
    return conn;
  } catch (error) {
    try {
      conn.close();
    } catch {}
    throw error;
  }
}

function walSidecarSize(abs: string): number {
  try {
    return statSync(`${abs}-wal`).size;
  } catch {
    return 0;
  }
}

function classifyImmutableFailure(error: unknown): DatabaseError {
  if (error instanceof DatabaseError) return error;
  const code = errorCode(error);
  if (code === "SQLITE_NOTADB" || code === "SQLITE_CORRUPT") return corruptDatabaseError();
  return walUnavailableError(
    "WAL auxiliary files are missing or unreadable; cannot open a complete read-only snapshot",
  );
}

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
   *
   * A checkpointed WAL-mode database (no non-empty -wal) is complete in the main
   * file, so open it with immutable=1: SQLite never creates -wal/-shm sidecars
   * during preflight, and standalone .db copies work read-only. Pending WAL
   * frames need an existing -shm to be read safely; missing sidecars are reported
   * as WAL auxiliary files unavailable instead of creating files or reading stale
   * bytes.
   */
  static openReadonly(path: string, opts: { busyTimeoutMs?: number } = {}): Database {
    const database = new Database(path, opts);
    const abs = resolve(path);
    assertReadableDatabaseFile(abs);
    const walMode = isWalHeader(readHeader(abs));
    const timeout = `PRAGMA busy_timeout = ${Math.trunc(database.busyTimeoutMs)}`;
    if (walMode) {
      // A checkpointed WAL database (no non-empty -wal) is complete in the main
      // file. Read it via immutable=1 so SQLite never creates -wal/-shm sidecars
      // during preflight, even when the target directory is writable.
      if (walSidecarSize(abs) === 0) {
        try {
          database.db = openVerifiedReadonly(
            `${pathToFileURL(abs).href}?immutable=1`,
            timeout,
            true,
          );
          return database;
        } catch (fallbackError) {
          throw classifyImmutableFailure(fallbackError);
        }
      }
      // Pending WAL frames must be read through SQLite's WAL machinery, which
      // needs an existing -shm. Refuse instead of letting a read-only open
      // silently create the sidecar file.
      if (!existsSync(`${abs}-shm`)) {
        throw walUnavailableError(
          "WAL auxiliary files are incomplete (-shm is missing); keep -wal/-shm available or provide a checkpointed .db",
        );
      }
    }
    try {
      database.db = openVerifiedReadonly(abs, timeout);
      return database;
    } catch (firstError) {
      throw classifyReadonlyFailure(firstError, walMode);
    }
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
  if (!rows.length || rows.length > MIGRATIONS.length) {
    throw new DatabaseError("unknown schema", "schema");
  }
  rows.forEach((r, i) => {
    if (r.version !== i + 1 || r.checksum !== checksum(MIGRATIONS[i]!)) {
      throw new DatabaseError("snapshot migration mismatch", "schema");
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
