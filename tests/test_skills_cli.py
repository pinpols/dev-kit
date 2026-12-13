from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from skill_helpers import make_skill_tree

from devkit.cli import main
from devkit.core.db import Database
from devkit.modules.skills.audit import _record_findings
from devkit.modules.skills.inventory import AgentRoot
from devkit.modules.skills.isolation import create_plan
from devkit.modules.skills.models import (
    Completeness,
    EngineResult,
    Finding,
    ReviewStatus,
    TaskStatus,
)


def test_cli_inventory_scan_json(tmp_path, monkeypatch, capsys):
    root = tmp_path / "root"
    make_skill_tree(root, "cli-demo")
    import devkit.modules.skills.audit as audit_mod

    monkeypatch.setattr(
        audit_mod, "load_roots", lambda **kwargs: [AgentRoot("Test", root, "test")]
    )
    code = main(
        [
            "skills",
            "scan",
            "--inventory-only",
            "--json",
            "--output-dir",
            str(tmp_path / "out"),
            "--db-path",
            str(tmp_path / "db.sqlite"),
            "--no-open",
        ]
    )
    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["inventory_only"] is True
    assert payload["summary"]["skills"] == 1
    assert Path(payload["report_path"]).is_file()


def test_cli_review_set_and_list(tmp_path, capsys):
    db_path = tmp_path / "db.sqlite"
    db = Database(db_path).open()
    finding = Finding(
        engine="cisco",
        rule_id="R1",
        category="cat",
        severity="HIGH",
        title="CLI finding",
        file="SKILL.md",
        line=1,
        snippet="match",
    )
    finding.ensure_fingerprint("content")
    result = EngineResult(
        engine="cisco",
        display_name="Cisco",
        engine_version="2.3.3",
        rules_fingerprint="rules",
        status=TaskStatus.OK,
        completeness=Completeness.COMPLETE,
        findings=[finding],
    )
    _record_findings(
        db, "run-1", SimpleNamespace(asset_id="asset"), result, "2026-01-01T00:00:00+00:00"
    )
    db.close()

    code = main(
        [
            "skills",
            "review",
            "set",
            "--fingerprint",
            finding.fingerprint,
            "--status",
            "FALSE_POSITIVE",
            "--note",
            "checked manually",
            "--reviewer",
            "tester",
            "--db-path",
            str(db_path),
            "--json",
        ]
    )
    assert code == 0
    saved = json.loads(capsys.readouterr().out)
    assert saved["status"] == ReviewStatus.FALSE_POSITIVE.value

    code = main(
        ["skills", "review", "list", "--json", "--db-path", str(db_path)]
    )
    assert code == 0
    rows = json.loads(capsys.readouterr().out)
    assert rows[0]["finding_fingerprint"] == finding.fingerprint
    assert rows[0]["finding_title"] == "CLI finding"


def test_cli_isolate_refuses_without_yes_and_restores_with_yes(tmp_path, capsys):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "iso-demo")
    db_path = tmp_path / "db.sqlite"
    db = Database(db_path).open()
    from devkit.modules.skills.inventory import fingerprint_tree

    digest = fingerprint_tree(skill)[0]
    db.execute(
        "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash,"
        " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
        ("asset-iso", str(skill), skill.name, digest, "OK", "VERIFIED_LOCAL", "now"),
    )
    db.execute(
        "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at)"
        " VALUES(?,?,?,?,?)",
        ("asset-iso", "A", str(skill), "用户目录候选", "now"),
    )
    db.commit()
    plan = create_plan(
        db,
        asset_id="asset-iso",
        reason="cli test",
        operator="tester",
        roots=[root],
        quarantine_root=tmp_path / "q",
        plans_dir=tmp_path / "plans",
    )
    db.close()

    plan_path = tmp_path / "plans" / f"{plan.plan_id}.json"
    assert (
        main(
            [
                "skills",
                "isolate",
                "apply",
                "--plan",
                str(plan_path),
                "--db-path",
                str(db_path),
            ]
        )
        == 2
    )
    assert skill.exists()

    assert (
        main(
            [
                "skills",
                "isolate",
                "apply",
                "--plan",
                str(plan_path),
                "--db-path",
                str(db_path),
                "--yes",
            ]
        )
        == 0
    )
    assert not skill.exists()

    assert (
        main(
            [
                "skills",
                "isolate",
                "restore",
                "--id",
                plan.isolation_id,
                "--db-path",
                str(db_path),
                "--yes",
            ]
        )
        == 0
    )
    assert skill.exists()
