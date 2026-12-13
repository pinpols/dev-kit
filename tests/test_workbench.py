import argparse
import json
import os
import pty
import select
import subprocess
import sys

import pytest

from devkit.cli import main
from devkit.commands.registry import Parser, build_parser, dispatch
from devkit.workbench.session import Session


def test_parser_collisions_and_static_candidates():
    p = Parser()
    sub = p.add_subparsers()
    sub.add_parser("item", aliases=["alias"])
    with pytest.raises((argparse.ArgumentError, ValueError)):
        sub.add_parser("alias")
    sub.add_parser("exit")
    with pytest.raises(ValueError):
        p.validate()
    s = Session(build_parser())
    assert "/skills" in s.complete("/sk")
    assert "--inventory-only" in s.complete("/skills scan --inv")
    assert s.complete("/skills scan --engine ") == ["cisco", "nvidia"]
    assert s.complete('/skills scan "bad') == []
    s.execute("/skills")
    assert "/scan" in s.complete("/s")
    assert s.complete("/scan --engine n") == ["nvidia"]


def test_navigation_errors_history_and_no_replay(capsys, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    hist = []
    s = Session(build_parser())
    for line in [
        "/modules",
        "",
        "   ",
        "/skills",
        "/help",
        "/scan --help",
        "/scan --inv",
        '/scan "bad',
        "/review set --note private",
        "/back",
        "/unknown",
    ]:
        assert s.execute(line, hist.append)
    assert hist == ["/modules"]
    assert not s.execute("/exit")
    assert not list(tmp_path.iterdir())
    captured = capsys.readouterr()
    assert "private" not in captured.err + captured.out
    assert captured.out.count("skills: scan/review/isolate/reports") == 1


def test_scoped_dispatch_equivalence(tmp_path, monkeypatch, capsys):
    from skill_helpers import make_skill_tree

    from devkit.modules.skills import audit
    from devkit.modules.skills.inventory import AgentRoot

    root = tmp_path / "中文 directory"
    make_skill_tree(root, "demo")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(
        audit, "load_roots", lambda **_: [AgentRoot("test", root, "test")]
    )
    s = Session(build_parser())
    args = ["--json", "--no-db", "--inventory-only", "--output-dir", str(root / "out")]
    assert main(["skills", "scan", *args]) == 0
    baseline = json.loads(capsys.readouterr().out)
    import shlex

    for prefix in ("/skills scan", "/scan"):
        s.execute(prefix + " " + shlex.join(args))
        data = json.loads(capsys.readouterr().out)
        assert data["summary"] == baseline["summary"]
        assert data["skills"][0]["asset_id"] == baseline["skills"][0]["asset_id"]
        s.execute("/skills")
        capsys.readouterr()


def test_config_precedence_and_authorization(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HOME", str(tmp_path))
    p = tmp_path / ".config/devkit/config.toml"
    p.parent.mkdir(parents=True)
    p.write_text('[scan]\njobs=2\n[storage]\ndb_path="' + str(tmp_path / "db") + '"')
    parser = build_parser()
    from devkit.commands.registry import configure

    for extra, expected in (([], 2), (["--jobs", "3"], 3)):
        args = parser.parse_args(["skills", "scan", *extra])
        configure(args)
        assert args.jobs == expected
    cmd = ["skills", "isolate", "restore", "--id", "x", "--json"]
    assert parser.parse_args([*cmd, "--yes"]).yes
    assert dispatch(parser, cmd) == 2
    assert not (tmp_path / "db").exists()
    assert json.loads(capsys.readouterr().out)["code"] == 2
    p.write_text("invalid")
    assert dispatch(parser, ["--version"]) == 0
    assert dispatch(parser, ["skills", "scan", "--json"]) == 2


def test_storage_roundtrip(tmp_path, capsys):
    from devkit.core.db import Database

    original = tmp_path / "old.db"
    with Database(original):
        pass
    for cmd in (["status"], ["prune", "--dry-run"], ["backup"]):
        assert main(["storage", *cmd, "--db-path", str(original), "--json"]) == 0
        payload = json.loads(capsys.readouterr().out)
    target = tmp_path / "new.db"
    argv = ["storage", "restore", "--from", payload["backup"], "--db-path", str(target)]
    assert main(argv) == 2 and not target.exists()
    assert main([*argv, "--yes"]) == 0 and target.exists()
    assert main([*argv, "--yes"]) == 2


def test_interrupt_does_not_exit_session(monkeypatch, capsys):
    from devkit.commands import system

    def interrupt(args):
        raise KeyboardInterrupt

    monkeypatch.setattr(system, "diagnose", interrupt)
    s = Session(build_parser())
    assert s.execute("/doctor")
    assert "130" in capsys.readouterr().err
    assert s.execute("/modules")


@pytest.mark.parametrize("mode", ["tty", "ci", "pipe", "redirect", "plain"])
def test_entry_modes(tmp_path, mode):
    env = {
        **os.environ,
        "HOME": str(tmp_path),
        "TERM": "dumb" if mode == "plain" else "xterm",
    }
    env.pop("CI", None)
    if mode == "ci":
        env["CI"] = "true"
    master, slave = pty.openpty()
    try:
        proc = subprocess.Popen(
            [sys.executable, "-m", "devkit.cli"],
            env=env,
            stdin=subprocess.PIPE if mode == "pipe" else slave,
            stdout=subprocess.PIPE if mode == "redirect" else slave,
            stderr=slave if mode in ("tty", "plain") else subprocess.PIPE,
        )
        try:
            if mode in ("tty", "plain"):
                output = b""
                for cmd in (b"/skills", b"/back", b"/exit"):
                    chunk = b""
                    while "❯".encode() not in chunk:
                        assert select.select([master], [], [], 5)[0], chunk
                        chunk += os.read(master, 8192)
                    output += chunk
                    os.write(master, cmd + b"\n")
                # macOS waits for the terminal output to drain before resetting tty modes.
                for _ in range(50):
                    if proc.poll() is not None:
                        break
                    if select.select([master], [], [], 0.1)[0]:
                        output += os.read(master, 8192)
            assert proc.wait(timeout=8) == (0 if mode in ("tty", "plain") else 2)
            if mode in ("tty", "plain"):
                assert b"devkit / skills" in output
            else:
                assert b"usage:" in proc.stderr.read()
            assert not list(tmp_path.iterdir())
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.communicate()
    finally:
        os.close(master)
        os.close(slave)


def test_status_and_lists_do_not_create_database(tmp_path, capsys):
    db = tmp_path / "absent.db"
    for cmd in (
        ["status"],
        ["skills", "review", "list"],
        ["skills", "isolate", "list"],
    ):
        assert main([*cmd, "--db-path", str(db), "--json"]) == 0
        assert json.loads(capsys.readouterr().out) in ([], {"state": "unchecked"})
        assert not db.exists()


def test_reports_and_full_inventory(tmp_path, monkeypatch, capsys):
    from skill_helpers import make_skill_tree

    from devkit.modules.skills import inventory

    monkeypatch.setattr(inventory, "HOME", tmp_path)
    make_skill_tree(tmp_path / ".codex/plugins/cache", "sample")
    out = tmp_path / "out"
    old = out / "agent-security-test"
    old.mkdir(parents=True)
    (old / "inventory.json").write_text("{}")
    for extra, count in [([], 0), (["--full"], 1)]:
        assert (
            main(
                [
                    "skills",
                    "scan",
                    "--inventory-only",
                    "--no-db",
                    "--incremental",
                    "--output-dir",
                    str(out),
                    "--json",
                    *extra,
                ]
            )
            == 0
        )
        assert json.loads(capsys.readouterr().out)["summary"]["skills"] == count
    assert main(["skills", "reports", "--output-dir", str(out), "--json"]) == 0
    assert len(json.loads(capsys.readouterr().out)) == 3


def test_summary_readonly_and_stale(tmp_path, capsys):
    from devkit.core.db import Database

    db = tmp_path / "audit.db"
    with Database(db) as conn:
        conn.execute(
            "INSERT INTO runs VALUES('x','skills','local','ok','2020','2020-01-01T00:00:00+00:00','private-marker','{}')"
        )
        conn.commit()
    before = list(tmp_path.iterdir())
    assert main(["status", "--json", "--db-path", str(db)]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["state"] == "stale" and "private-marker" not in str(data)
    assert list(tmp_path.iterdir()) == before


def test_history_uses_whitelist_and_disables_readline_auto_history(monkeypatch):
    import types

    from devkit.workbench.session import editor

    calls = []
    api = types.SimpleNamespace(
        set_auto_history=lambda enabled: calls.append(enabled),
        clear_history=lambda: calls.append("clear"),
        get_completer=lambda: None,
        get_completer_delims=lambda: " ",
        set_completer=lambda c: None,
        set_completer_delims=lambda d: None,
        parse_and_bind=lambda b: None,
        add_history=calls.append,
    )
    monkeypatch.setitem(sys.modules, "readline", api)
    monkeypatch.setenv("TERM", "xterm")
    session = Session(build_parser())
    with editor(session) as history:
        session.execute("/modules", history)
        session.execute("/skills review set --note marker", history)
    assert calls == [False, "clear", "/modules", "clear"]


def test_subprocess_group_cancel(tmp_path):
    import threading
    import time

    from devkit.modules.skills import runner

    ready = tmp_path / "ready"
    result = []

    def run():
        result.append(
            runner.run_process(
                [
                    sys.executable,
                    "-c",
                    "import pathlib,time,sys; pathlib.Path(sys.argv[1]).touch(); time.sleep(15)",
                    str(ready),
                ],
                timeout=20,
            )
        )

    thread = threading.Thread(target=run)
    thread.start()
    try:
        until = time.monotonic() + 5
        while not ready.exists() and time.monotonic() < until:
            time.sleep(0.01)
        assert ready.exists()
    finally:
        runner.terminate_active()
        thread.join(4)
    assert not thread.is_alive()
    assert result[0].exit_code < 0
    assert not runner._ACTIVE_PROCS
