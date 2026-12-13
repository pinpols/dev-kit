"""Minimal SQLite access layer.

Native sqlite3 only: no ORM, no server.  The database is opened lazily and
migrations are applied from packaged SQL files.  Callers must not share a
connection across threads.
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"


class DatabaseError(RuntimeError):
    pass


def _migration_files() -> list[Path]:
    return sorted(MIGRATIONS_DIR.glob("[0-9][0-9][0-9]_*.sql"))


def _checksum(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class Database:
    """Small wrapper around one sqlite3 connection.

    Foreign keys are enabled, WAL is requested when possible, and migrations
    are versioned with a checksum.  A failed migration rolls back and leaves
    the previous database usable.
    """

    def __init__(self, path: Path | str, *, busy_timeout_ms: int = 5000) -> None:
        self.path = Path(path).expanduser()
        self.busy_timeout_ms = busy_timeout_ms
        self._conn: sqlite3.Connection | None = None

    @property
    def conn(self) -> sqlite3.Connection:
        if self._conn is None:
            raise DatabaseError("database is not open")
        return self._conn

    def open(self) -> Database:
        if self._conn is not None:
            return self
        parent = self.path.parent
        created = not parent.exists()
        parent.mkdir(parents=True, exist_ok=True)
        if created:
            # Never tighten permissions on a directory the user already owns
            # and chose (e.g. --db-path ./devkit.db in a shared repo).
            try:
                parent.chmod(0o700)
            except OSError:
                pass
        if self.path.is_symlink():
            raise DatabaseError("refusing a symlink database")
        if not self.path.exists():
            try:
                os.close(os.open(self.path, os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600))
            except FileExistsError:
                pass
        conn = sqlite3.connect(self.path, timeout=self.busy_timeout_ms / 1000)
        self._conn = conn
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute(f"PRAGMA busy_timeout = {int(self.busy_timeout_ms)}")
            conn.execute("PRAGMA synchronous = FULL")
            self.apply_migrations()
            try:
                self.journal_mode=str(conn.execute("PRAGMA journal_mode = WAL").fetchone()[0])
            except sqlite3.DatabaseError:
                self.journal_mode="unknown"
        except BaseException:
            self.close()
            raise
        return self

    def apply_migrations(self) -> None:
        conn = self.conn
        from devkit.core.storage import backup_path, snapshot

        files = _migration_files()
        if not files:
            raise DatabaseError("migration files missing")
        existing = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
        if existing and not any(row[0] == "schema_migrations" for row in existing):
            raise DatabaseError("unrecognized database")
        applied = (
            dict(conn.execute("SELECT version, checksum FROM schema_migrations"))
            if existing
            else {}
        )
        if set(applied) != set(range(1, len(applied) + 1)) or len(applied) > len(files):
            raise DatabaseError("unknown or incomplete schema")
        scripts = []
        for version, path in enumerate(files, 1):
            if int(path.name[:3]) != version:
                raise DatabaseError("invalid migration sequence")
            text = path.read_text(encoding="utf-8")
            digest = _checksum(text)
            if version in applied:
                if applied[version] != digest:
                    raise DatabaseError("migration checksum changed")
                continue
            scripts.append(text)
            scripts.append(
                f"INSERT INTO schema_migrations VALUES({version},datetime('now'),'{digest}');"
            )
        if not scripts:
            return
        if existing:
            snapshot(conn, backup_path(self.path))
        try:
            conn.executescript(
                "\n".join(
                    [
                        "BEGIN IMMEDIATE;",
                        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT NOT NULL);",
                        *scripts,
                        "COMMIT;",
                    ]
                )
            )
        except sqlite3.DatabaseError as exc:
            conn.rollback()
            raise DatabaseError("schema migration failed") from exc

    def execute(self, sql: str, params: tuple | dict = ()) -> sqlite3.Cursor:
        return self.conn.execute(sql, params)

    def executemany(self, sql: str, rows) -> sqlite3.Cursor:
        return self.conn.executemany(sql, rows)

    def commit(self) -> None:
        self.conn.commit()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        conn = self.conn
        try:
            conn.execute("BEGIN")
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def __enter__(self) -> Database:
        return self.open()

    def __exit__(self, *exc) -> None:
        self.close()


def open_database(
    path: Path | str | None, *, busy_timeout_ms: int = 5000
) -> Database | None:
    """Open a database, returning ``None`` when no path is configured.

    A broken database must not take down an audit; callers treat ``None`` as
    "cache/review storage unavailable" and continue read-only.
    """
    if path is None:
        return None
    try:
        return Database(path, busy_timeout_ms=busy_timeout_ms).open()
    except (sqlite3.DatabaseError, OSError, DatabaseError):
        return None


def verify_schema(conn: sqlite3.Connection) -> None:
    """Accept only a prefix of the packaged migration history."""
    rows = list(
        conn.execute("SELECT version, checksum FROM schema_migrations ORDER BY version")
    )
    files = _migration_files()
    if not rows or len(rows) > len(files):
        raise DatabaseError("unknown schema")
    for i, (version, digest) in enumerate(rows, 1):
        if version != i or digest != _checksum(
            files[i - 1].read_text(encoding="utf-8")
        ):
            raise DatabaseError("snapshot migration mismatch")
