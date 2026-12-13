import sqlite3
import subprocess
import sys

import pytest

from devkit.core import db, storage
from devkit.core.config import load_config


def test_config(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    f = tmp_path / ".config/devkit/config.toml"
    f.parent.mkdir(parents=True)
    f.write_text("[scan]\njobs=2")
    assert load_config()["scan"]["jobs"] == 2
    for value in ("jobs=33", "jobs=true", "unknown=1"):
        f.write_text("[scan]\n" + value)
        with pytest.raises(ValueError):
            load_config()


def test_migration_backup_and_rollback(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    migrations = tmp_path / "migrations"
    migrations.mkdir()
    monkeypatch.setattr(db, "MIGRATIONS_DIR", migrations)
    first = migrations / "001_first.sql"
    first.write_text("CREATE TABLE t(x);")
    with db.Database(path) as store:
        with store.transaction() as c:
            c.execute("INSERT INTO t VALUES(7)")
        with pytest.raises(KeyboardInterrupt), store.transaction() as c:
            c.execute("DELETE FROM t")
            raise KeyboardInterrupt
        assert store.execute("SELECT x FROM t").fetchone()[0] == 7
    (migrations / "002_second.sql").write_text("DELETE FROM t; INVALID SQL;")
    with pytest.raises(db.DatabaseError):
        db.Database(path).open()
    backup = next((tmp_path / "backups").glob("*.db"))
    assert backup.stat().st_mode & 0o777 == 0o600
    with pytest.raises(ValueError):
        storage.restore(backup, path, confirmed=True)
    restored = tmp_path / "restored.db"
    with pytest.raises(ValueError):
        storage.restore(backup, restored, confirmed=False)
    storage.restore(backup, restored, confirmed=True)
    for file in (path, restored):
        with sqlite3.connect(file) as conn:
            assert conn.execute("SELECT x FROM t").fetchone() == (7,)
        conn.close()
    first.write_text("SELECT 1;")
    with pytest.raises(db.DatabaseError, match="checksum"):
        db.Database(path).open()


def test_competing_process_and_crash(tmp_path):
    path = tmp_path / "contended.db"
    with db.Database(path, busy_timeout_ms=40) as store:
        child = subprocess.Popen(
            [
                sys.executable,
                "-c",
                """import sqlite3,sys,os
c=sqlite3.connect(sys.argv[1])
c.execute("BEGIN IMMEDIATE")
c.execute("DELETE FROM schema_migrations")
print('ready',flush=True)
input()
os._exit(7)
""",
                str(path),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )
        try:
            assert child.stdout.readline() == b"ready\n"
            with pytest.raises(sqlite3.OperationalError, match="locked"):
                store.execute("BEGIN IMMEDIATE")
        finally:
            child.communicate(b"stop\n", timeout=5)
        assert child.returncode == 7
        assert (
            store.execute("SELECT COUNT(*) FROM schema_migrations").fetchone()[0] >= 2
        )
