import json
import os

from devkit.cli import main


def test_path_alias_shim_and_distinct_targets(tmp_path, monkeypatch, capsys):
    folders = [tmp_path / name for name in ("a", "b", "shims", "c")]
    for d in folders:
        d.mkdir()
    for d in (folders[0], folders[2], folders[3]):
        file = d / "codex"
        file.write_text("must not run")
        file.chmod(0o700)
    (folders[1] / "codex").symlink_to(folders[0] / "codex")
    monkeypatch.setenv("PATH", os.pathsep.join(map(str, folders)))
    assert main(["agent", "duplicates", "--json"]) == 1
    row = next(
        r for r in json.loads(capsys.readouterr().out)["checks"] if r["name"] == "codex"
    )
    assert "targets=2, shims=1" in row["detail"]
    assert main(["package", "list", "--plain"]) == 0


def test_local_git_and_permissions(tmp_path, monkeypatch, capsys):
    import subprocess

    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    assert main(["git", "status", "--root", str(tmp_path), "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["checks"][0]["detail"] == "1"
    monkeypatch.setenv("HOME", str(tmp_path))
    path = tmp_path / ".config/devkit"
    path.mkdir(parents=True)
    path.chmod(0o755)
    (path / "secret").write_text("private-marker")
    assert main(["security", "permissions", "--json"]) == 1
    assert "private-marker" not in capsys.readouterr().out


def test_jar_mac_proxy(tmp_path, capsys, monkeypatch):
    from zipfile import ZipFile

    f = tmp_path / "app.jar"
    with ZipFile(f, "w") as z:
        z.writestr("META-INF/MANIFEST.MF", "")
        z.writestr("a.class", "")
    assert main(["java", "jar-check", str(f), "--json"]) == 0
    assert main(["mac", "doctor", "--json"]) in (0, 1)
    monkeypatch.setenv("HTTPS_PROXY", "private-marker")
    assert main(["network", "proxy", "--json"]) == 0
    assert "private-marker" not in capsys.readouterr().out


def test_project_pg_and_backup(tmp_path, capsys):
    from devkit.core.db import Database

    path = tmp_path / "test.db"
    with Database(path):
        pass
    assert main(["storage", "backup", "--db-path", str(path), "--json"]) == 0
    backup = json.loads(capsys.readouterr().out)["backup"]
    assert main(["backup", "verify", backup, "--json"]) == 0
    assert main(["postgres", "doctor", "--json"]) in (0, 1)
    (tmp_path / "pom.xml").write_text("")
    assert (
        main(
            [
                "project",
                "doctor",
                "--root",
                str(tmp_path),
                "--report",
                "--output-dir",
                str(tmp_path),
            ]
        )
        == 1
    )
    assert list(tmp_path.glob("devkit-project-*/index.html"))


def test_all_leaf_help(capsys):
    from devkit.commands.registry import build_parser, dispatch

    parser = build_parser()

    def walk(node, path):
        children = node.children()
        if not children:
            assert dispatch(parser, [*path, "--help"]) == 0
            assert "usage:" in capsys.readouterr().out
        for name, child in children.items():
            walk(child, [*path, name])

    walk(parser, [])
