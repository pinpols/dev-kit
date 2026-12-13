"""Starter storage probe: never creates or migrates a database implicitly."""
import sqlite3
from pathlib import Path


def check(path: Path) -> str:
    if not path.is_file():
        return "not initialized"
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5) as conn:
        return "; ".join(row[0] for row in conn.execute("PRAGMA quick_check"))
