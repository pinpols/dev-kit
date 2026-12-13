"""Minimal SQLite access layer.

Native sqlite3 only: no ORM, no server.  The database is opened lazily and
migrations are applied from packaged SQL files.  Callers must not share a
connection across threads.
"""
from __future__ import annotations

import hashlib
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
        conn = sqlite3.connect(self.path, timeout=self.busy_timeout_ms / 1000)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(f"PRAGMA busy_timeout = {int(self.busy_timeout_ms)}")
        try:
            mode = conn.execute("PRAGMA journal_mode = WAL").fetchone()[0]
        except sqlite3.DatabaseError:
            mode = "unknown"
        conn.execute("PRAGMA synchronous = FULL")
        self._conn = conn
        self.journal_mode = str(mode)
        self.apply_migrations()
        return self

    def apply_migrations(self) -> None:
        conn = self.conn
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            "version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT NOT NULL)"
        )
        applied = {
            int(row["version"]): str(row["checksum"])
            for row in conn.execute("SELECT version, checksum FROM schema_migrations")
        }
        for path in _migration_files():
            version = int(path.name[:3])
            text = path.read_text(encoding="utf-8")
            digest = _checksum(text)
            if version in applied:
                if applied[version] != digest:
                    raise DatabaseError(
                        f"migration {path.name} checksum changed; refusing to continue"
                    )
                continue
            try:
                script = f"BEGIN;\n{text}\nINSERT INTO schema_migrations(version, applied_at, checksum) VALUES({version}, datetime('now'), '{digest}');\nCOMMIT;"
                conn.executescript(script)
            except sqlite3.DatabaseError as exc:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.DatabaseError:
                    pass
                raise DatabaseError(f"migration {path.name} failed: {exc}") from exc
        conn.commit()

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
        except Exception:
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


def open_database(path: Path | str | None) -> Database | None:
    """Open a database, returning ``None`` when no path is configured.

    A broken database must not take down an audit; callers treat ``None`` as
    "cache/review storage unavailable" and continue read-only.
    """
    if path is None:
        return None
    try:
        return Database(path).open()
    except (sqlite3.DatabaseError, OSError, DatabaseError):
        return None
