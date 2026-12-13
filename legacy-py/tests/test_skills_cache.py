from __future__ import annotations

import dataclasses
from datetime import UTC, datetime, timedelta

from devkit.core.db import Database
from devkit.modules.skills.cache import (
    CacheKeyInputs,
    ScanCache,
    executable_sha256,
    source_context_hash,
)
from devkit.modules.skills.models import (
    Completeness,
    EngineResult,
    Finding,
    TaskStatus,
)


def inputs(**overrides) -> CacheKeyInputs:
    base = {
        "engine": "cisco",
        "engine_version": "2.3.3",
        "executable_sha256": "exe",
        "rules_fingerprint": "rules",
        "argv": ["skill-scanner", "scan"],
        "scan_depth": {"behavioral": True},
        "content_hash": "content",
        "canonical_path": "/tmp/skill",
        "source_context_hash": "ctx",
        "timeout_seconds": 180,
    }
    base.update(overrides)
    return CacheKeyInputs(**base)


def result(**overrides) -> EngineResult:
    item = Finding(
        engine="cisco",
        rule_id="R1",
        category="cat",
        severity="HIGH",
        title="title",
        file="SKILL.md",
        line=1,
        snippet="match",
        evidence_ref="evidence.json",
    )
    item.ensure_fingerprint("content")
    base = EngineResult(
        engine="cisco",
        display_name="Cisco",
        engine_version="2.3.3",
        rules_fingerprint="rules",
        status=TaskStatus.OK,
        exit_code=0,
        completeness=Completeness.COMPLETE,
        findings=[item],
        evidence_path="evidence.json",
        evidence_sha256="sha",
    )
    for key, value in overrides.items():
        setattr(base, key, value)
    return base


def test_cache_key_changes_for_every_invalidating_input():
    base = inputs().key()
    assert base != inputs(content_hash="other").key()
    assert base != inputs(engine_version="2.3.4").key()
    assert base != inputs(executable_sha256="other").key()
    assert base != inputs(rules_fingerprint="other").key()
    assert base != inputs(argv=["skill-scanner", "scan", "--x"]).key()
    assert base != inputs(scan_depth={"behavioral": False}).key()
    assert base != inputs(canonical_path="/tmp/other").key()
    assert base != inputs(source_context_hash="other").key()
    assert base != inputs(timeout_seconds=60).key()
    assert base != dataclasses.replace(inputs(), devkit_version="9.9.9").key()
    assert base != dataclasses.replace(inputs(), schema_version=99).key()


def test_cache_roundtrip_and_evidence_tamper_invalidates(tmp_path):
    db = Database(tmp_path / "db.sqlite").open()
    evidence = tmp_path / "evidence.json"
    evidence.write_bytes(b'{"ok": true}')
    cache = ScanCache(db, ttl_days=7, evidence_dir=tmp_path)
    key = inputs().key()
    item = result()
    item.evidence_path = str(evidence)
    item.evidence_sha256 = __import__("hashlib").sha256(evidence.read_bytes()).hexdigest()
    assert cache.put(
        key,
        item,
        evidence_path=evidence,
        evidence_sha256=item.evidence_sha256,
        engine_version="2.3.3",
        rules_fingerprint="rules",
        content_hash="content",
        context_hash="ctx",
    )
    hit = cache.get(key)
    assert hit is not None
    assert hit.cache_hit is True
    assert hit.findings[0].rule_id == "R1"
    assert cache.hits == 1

    evidence.write_bytes(b"tampered")
    assert cache.get(key) is None
    db.close()


def test_expired_cache_is_removed(tmp_path):
    db = Database(tmp_path / "db.sqlite").open()
    evidence = tmp_path / "evidence.json"
    evidence.write_bytes(b"{}")
    cache = ScanCache(db, ttl_days=1, evidence_dir=tmp_path)
    key = inputs().key()
    item = result()
    assert cache.put(
        key,
        item,
        evidence_path=evidence,
        evidence_sha256="whatever",
        engine_version="2.3.3",
        rules_fingerprint="rules",
        content_hash="content",
        context_hash="ctx",
    )
    past = (datetime.now(UTC) - timedelta(days=2)).isoformat()
    db.execute("UPDATE scan_cache SET expires_at = ? WHERE cache_key = ?", (past, key))
    db.commit()
    assert cache.get(key) is None
    db.close()


def test_failures_and_incomplete_results_are_never_cached(tmp_path):
    db = Database(tmp_path / "db.sqlite").open()
    evidence = tmp_path / "evidence.json"
    evidence.write_bytes(b"{}")
    cache = ScanCache(db, ttl_days=7, evidence_dir=tmp_path)
    key = inputs().key()

    for broken in [
        result(status=TaskStatus.PARTIAL),
        result(status=TaskStatus.TIMEOUT, completeness=Completeness.FAILED),
        result(status=TaskStatus.PARSE_ERROR, completeness=Completeness.FAILED),
        result(completeness=Completeness.PARTIAL),
        result(completeness=Completeness.FAILED),
    ]:
        assert not cache.put(
            key,
            broken,
            evidence_path=evidence,
            evidence_sha256="sha",
            engine_version="2.3.3",
            rules_fingerprint="rules",
            content_hash="content",
            context_hash="ctx",
        )

    assert not cache.put(
        key,
        result(),
        evidence_path=evidence,
        evidence_sha256="sha",
        engine_version="UNKNOWN",
        rules_fingerprint="rules",
        content_hash="content",
        context_hash="ctx",
    )
    assert not cache.put(
        key,
        result(),
        evidence_path=evidence,
        evidence_sha256="sha",
        engine_version="2.3.3",
        rules_fingerprint="UNKNOWN",
        content_hash="content",
        context_hash="ctx",
    )
    assert cache.get(key) is None
    db.close()


def test_missing_evidence_is_a_miss(tmp_path):
    db = Database(tmp_path / "db.sqlite").open()
    cache = ScanCache(db, ttl_days=7)
    key = inputs().key()
    assert cache.get(key) is None
    db.close()


def test_executable_and_context_hashes(tmp_path):
    exe = tmp_path / "bin"
    exe.write_bytes(b"binary")
    assert executable_sha256(str(exe)) == __import__("hashlib").sha256(b"binary").hexdigest()
    assert executable_sha256(str(tmp_path / "missing")) == "UNKNOWN"

    class Asset:
        agents = ("A", "B")
        aliases = ("/a", "/b")
        categories = ("c",)

    assert source_context_hash(Asset()) == source_context_hash(Asset())
