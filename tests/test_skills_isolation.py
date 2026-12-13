from __future__ import annotations

import json
from pathlib import Path

import pytest
from skill_helpers import make_skill_tree

from devkit.core.db import Database
from devkit.modules.skills.inventory import fingerprint_tree
from devkit.modules.skills.isolation import (
    IsolationError,
    apply_plan,
    create_plan,
    list_records,
    restore,
)


def seed_asset(db: Database, skill: Path) -> str:
    digest, status, _ = fingerprint_tree(skill)
    asset_id = "asset-1"
    db.execute(
        "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash,"
        " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
        (asset_id, str(skill), skill.name, digest, status, "VERIFIED_LOCAL", "now"),
    )
    for agent in ("A", "B"):
        db.execute(
            "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at)"
            " VALUES(?,?,?,?,?)",
            (asset_id, agent, str(skill), "用户目录候选", "now"),
        )
    db.commit()
    return asset_id


def test_plan_does_not_move_and_apply_restore_roundtrip(tmp_path):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo", body="payload\n")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    quarantine = tmp_path / "quarantine"
    plans = tmp_path / "plans"

    plan = create_plan(
        db,
        asset_id=asset_id,
        reason="manual review",
        operator="tester",
        roots=[root],
        quarantine_root=quarantine,
        plans_dir=plans,
    )
    assert skill.exists()
    assert plan.status == "PLANNED"
    assert (plans / f"{plan.plan_id}.json").is_file()
    original_hash = fingerprint_tree(skill)[0]

    applied = apply_plan(db, plans / f"{plan.plan_id}.json")
    assert not skill.exists()
    assert applied["status"] == "APPLIED"
    payload = Path(applied["quarantine_path"]) / "payload"
    assert payload.is_dir()
    manifest = json.loads(Path(applied["manifest_path"]).read_text())
    assert fingerprint_tree(Path(manifest["backup_path"]))[0] == original_hash
    assert manifest["content_hash"] == original_hash
    assert manifest["original_path"] == str(skill)
    assert manifest["aliases"] == [str(skill)]
    assert list_records(db)[0]["status"] == "APPLIED"

    restored = restore(db, plan.isolation_id, operator="tester")
    assert skill.is_dir()
    assert fingerprint_tree(skill)[0] == original_hash
    assert restored["status"] == "RESTORED"
    assert list_records(db)[0]["status"] == "RESTORED"
    db.close()


def test_apply_refuses_when_content_changed_after_plan(tmp_path):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    plan = create_plan(
        db,
        asset_id=asset_id,
        reason="review",
        operator="tester",
        roots=[root],
        quarantine_root=tmp_path / "q",
        plans_dir=tmp_path / "plans",
    )
    (skill / "notes.txt").write_text("changed", encoding="utf-8")
    with pytest.raises(IsolationError, match="changed"):
        apply_plan(db, tmp_path / "plans" / f"{plan.plan_id}.json")
    assert skill.exists()
    db.close()


def test_restore_refuses_to_overwrite_existing_path(tmp_path):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    plan = create_plan(
        db,
        asset_id=asset_id,
        reason="review",
        operator="tester",
        roots=[root],
        quarantine_root=tmp_path / "q",
        plans_dir=tmp_path / "plans",
    )
    apply_plan(db, tmp_path / "plans" / f"{plan.plan_id}.json")
    skill.mkdir()
    (skill / "new.txt").write_text("new", encoding="utf-8")
    with pytest.raises(IsolationError, match="already exists"):
        restore(db, plan.isolation_id, operator="tester")
    assert (skill / "new.txt").is_file()
    db.close()


def test_multiple_independent_copies_refuse_isolation(tmp_path):
    root = tmp_path / "root"
    first = make_skill_tree(root / "a", "demo")
    second = make_skill_tree(root / "b", "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, first)
    db.execute(
        "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at)"
        " VALUES(?,?,?,?,?)",
        (asset_id, "C", str(second), "用户目录候选", "now"),
    )
    db.commit()
    with pytest.raises(IsolationError, match="multiple independent copies"):
        create_plan(
            db,
            asset_id=asset_id,
            reason="review",
            operator="tester",
            roots=[root],
            quarantine_root=tmp_path / "q",
            plans_dir=tmp_path / "plans",
        )
    assert first.exists() and second.exists()
    db.close()


def test_unrecorded_or_tampered_plan_is_refused(tmp_path):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    plan = create_plan(
        db,
        asset_id=asset_id,
        reason="review",
        operator="tester",
        roots=[root],
        quarantine_root=tmp_path / "q",
        plans_dir=tmp_path / "plans",
    )
    plan_path = tmp_path / "plans" / f"{plan.plan_id}.json"
    payload = json.loads(plan_path.read_text())
    payload["real_path"] = str(tmp_path / "somewhere-else")
    plan_path.write_text(json.dumps(payload))

    with pytest.raises(IsolationError, match="do not match"):
        apply_plan(db, plan_path)
    assert skill.exists()

    fake = tmp_path / "plans" / "plan-fake.json"
    fake.write_text(json.dumps({**payload, "plan_id": "plan-fake"}))
    with pytest.raises(IsolationError, match="not recorded"):
        apply_plan(db, fake)
    assert skill.exists()
    db.close()


def test_restore_rejects_tampered_manifest_path(tmp_path):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    plan = create_plan(
        db,
        asset_id=asset_id,
        reason="review",
        operator="tester",
        roots=[root],
        quarantine_root=tmp_path / "q",
        plans_dir=tmp_path / "plans",
    )
    applied = apply_plan(db, tmp_path / "plans" / f"{plan.plan_id}.json")
    manifest_path = Path(applied["manifest_path"])
    manifest = json.loads(manifest_path.read_text())
    manifest["original_path"] = str(tmp_path / "elsewhere")
    manifest_path.write_text(json.dumps(manifest))

    with pytest.raises(IsolationError, match="does not match the recorded path"):
        restore(db, plan.isolation_id, operator="tester")
    assert not (tmp_path / "elsewhere").exists()
    db.close()


def test_restore_hash_mismatch_moves_payload_back(tmp_path, monkeypatch):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    plan = create_plan(
        db,
        asset_id=asset_id,
        reason="review",
        operator="tester",
        roots=[root],
        quarantine_root=tmp_path / "q",
        plans_dir=tmp_path / "plans",
    )
    applied = apply_plan(db, tmp_path / "plans" / f"{plan.plan_id}.json")

    import devkit.modules.skills.isolation as isolation_module

    calls = {"count": 0}

    def fake_hash(path):
        calls["count"] += 1
        return plan.expected_hash if calls["count"] == 1 else "mismatch"

    monkeypatch.setattr(isolation_module, "_current_hash", fake_hash)
    with pytest.raises(IsolationError, match="moved back"):
        restore(db, plan.isolation_id, operator="tester")
    assert not skill.exists()
    assert (Path(applied["quarantine_path"]) / "payload").is_dir()
    db.close()


def test_isolation_outside_roots_is_refused(tmp_path):
    root = tmp_path / "root"
    skill = make_skill_tree(root, "demo")
    db = Database(tmp_path / "db.sqlite").open()
    asset_id = seed_asset(db, skill)
    with pytest.raises(IsolationError, match="outside configured"):
        create_plan(
            db,
            asset_id=asset_id,
            reason="review",
            operator="tester",
            roots=[tmp_path / "elsewhere"],
            quarantine_root=tmp_path / "q",
            plans_dir=tmp_path / "plans",
        )
    assert skill.exists()
    db.close()


def test_reject_changed_quarantine_and_backup_failure(tmp_path,monkeypatch):
    import shutil

    root=tmp_path/"root"
    skill=make_skill_tree(root,"before")
    with Database(tmp_path/"db") as db:
        plan=create_plan(db,asset_id=seed_asset(db,skill),reason="review",operator="tester",
            roots=[root],quarantine_root=tmp_path/"q",plans_dir=tmp_path/"plans")
        file=tmp_path/"plans"/f"{plan.plan_id}.json"
        doc=json.loads(file.read_text())
        file.write_text(json.dumps({**doc,"quarantine_root":str(tmp_path/"changed")}))
        with pytest.raises(IsolationError,match="do not match"):
            apply_plan(db,file)
        file.write_text(json.dumps(doc))

        def fail(*args,**kwargs):
            raise OSError("disk full")
        monkeypatch.setattr(shutil,"copytree",fail)
        with pytest.raises(IsolationError,match="backup failed"):
            apply_plan(db,file)
        assert skill.is_dir()
