from devkit.core.status import Check


def verify(args) -> list[Check]:
    """只读校验 DevKit SQLite 快照完整性和迁移校验和。"""
    import sqlite3
    from contextlib import closing
    from pathlib import Path

    from devkit.core.db import verify_schema

    path = Path(args.path).expanduser()
    if not path.is_file() or path.is_symlink():
        return [Check("backup", "ERROR", "expected a regular snapshot file")]
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    ) as conn:
        verify_schema(conn)
        if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            return [Check("backup", "ERROR", "integrity check failed")]
    return [
        Check("backup", "OK", "SQLite integrity and migration checksums verified"),
        Check(
            "permissions",
            "WARN" if path.stat().st_mode & 0o077 else "OK",
            oct(path.stat().st_mode & 0o777),
        ),
    ]
