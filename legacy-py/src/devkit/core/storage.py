"""Starter storage probe: never creates or migrates a database implicitly."""

import sqlite3
from contextlib import closing
from pathlib import Path


def check(path: Path) -> str:
    if not path.is_file():
        return "not initialized"
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    ) as conn:
        return "; ".join(row[0] for row in conn.execute("PRAGMA quick_check"))


def snapshot(source: sqlite3.Connection, target: Path) -> Path:
    """Create a new private snapshot. Never replace an existing file."""
    import os

    if source.in_transaction:
        raise ValueError("finish transaction before backup")
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.close(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    try:
        with closing(sqlite3.connect(target)) as dest:
            source.backup(dest)
            if dest.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise sqlite3.DatabaseError("snapshot integrity check failed")
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    return target


def backup_path(path: Path) -> Path:
    from datetime import datetime
    from secrets import token_hex

    return (
        path.parent
        / "backups"
        / f"{path.name}-{datetime.now():%Y%m%d-%H%M%S}-{token_hex(4)}.db"
    )


def restore(source: Path, target: Path, *, confirmed: bool) -> Path:
    """Restore to a fresh path only, never replace a live database."""
    if not confirmed or target.exists() or target.is_symlink():
        raise ValueError("confirmation and a new destination required")
    with closing(
        sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)
    ) as conn:
        from devkit.core.db import verify_schema

        verify_schema(conn)
        return snapshot(conn, target)
