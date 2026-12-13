from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from devkit.core.db import Database
from devkit.modules.skills.audit import _record_findings
from devkit.modules.skills.models import (
    Completeness,
    EngineResult,
    Finding,
    ImpactAssessment,
    ReviewStatus,
    SkillAudit,
    SourceAssessment,
    SourceStatus,
    TaskStatus,
)
from devkit.modules.skills.review import (
    ReviewStore,
    find_finding,
    latest_reviews,
    review_summary,
)


def make_result(content_hash: str = "content") -> EngineResult:
    finding = Finding(
        engine="cisco",
        rule_id="R1",
        category="cat",
        severity="HIGH",
        title="Suspicious thing",
        file="SKILL.md",
        line=7,
        snippet="match text",
        evidence_ref="raw.json",
    )
    finding.ensure_fingerprint(content_hash)
    return EngineResult(
        engine="cisco",
        display_name="Cisco",
        engine_version="2.3.3",
        rules_fingerprint="rules-1",
        status=TaskStatus.OK,
        exit_code=0,
        completeness=Completeness.COMPLETE,
        findings=[finding],
        evidence_path="/tmp/raw.json",
        evidence_sha256="sha",
    )


def make_skill(result: EngineResult, content_hash: str = "content") -> SkillAudit:
    return SkillAudit(
        asset_id="asset",
        name="demo",
        path="/tmp/demo",
        content_hash=content_hash,
        agents=["A"],
        aliases=["/tmp/demo"],
        categories=["用户目录候选"],
        source=SourceAssessment(status=SourceStatus.VERIFIED_LOCAL),
        impact=ImpactAssessment(),
        engines={"cisco": result},
    )


def seeded_db(tmp_path: Path) -> tuple[Database, EngineResult]:
    db = Database(tmp_path / "db.sqlite").open()
    result = make_result()
    _record_findings(
        db,
        "run-1",
        SimpleNamespace(asset_id="asset"),
        result,
        "2026-01-01T00:00:00+00:00",
    )
    return db, result


def test_find_finding_and_latest_reviews_share_storage(tmp_path):
    db, result = seeded_db(tmp_path)
    finding = result.findings[0]
    row = find_finding(db, finding.fingerprint)
    assert row is not None
    assert row["asset_id"] == "asset"
    assert row["engine_version"] == "2.3.3"

    store = ReviewStore(db)
    store.set_review(
        finding_fingerprint=finding.fingerprint,
        status=ReviewStatus.FALSE_POSITIVE,
        note="manual check: expected pattern",
        reviewer="tester",
        asset_id="asset",
        content_hash="content",
        engine="cisco",
        rule_id="R1",
        engine_version="2.3.3",
        rules_fingerprint="rules-1",
    )
    records = latest_reviews(db)
    assert len(records) == 1
    assert records[0]["status"] == "FALSE_POSITIVE"
    assert records[0]["finding_title"] == "Suspicious thing"
    db.close()


def test_false_positive_keeps_raw_finding_and_hides_effective_risk(tmp_path):
    db, result = seeded_db(tmp_path)
    finding = result.findings[0]
    store = ReviewStore(db)
    store.set_review(
        finding_fingerprint=finding.fingerprint,
        status=ReviewStatus.FALSE_POSITIVE,
        note="reviewed",
        reviewer="tester",
        asset_id="asset",
        content_hash="content",
        engine="cisco",
        rule_id="R1",
        engine_version="2.3.3",
        rules_fingerprint="rules-1",
    )
    skill = make_skill(result)
    store.apply(skill)
    assert skill.findings[0].review_status is ReviewStatus.FALSE_POSITIVE
    assert skill.risk_findings == []
    assert skill.advisory_count == 0
    assert review_summary(skill)["false_positive_risk_findings"] == 1
    db.close()


def test_content_change_expires_false_positive(tmp_path):
    db, result = seeded_db(tmp_path)
    finding = result.findings[0]
    store = ReviewStore(db)
    store.set_review(
        finding_fingerprint=finding.fingerprint,
        status=ReviewStatus.FALSE_POSITIVE,
        note="reviewed",
        reviewer="tester",
        asset_id="asset",
        content_hash="content",
        engine="cisco",
        rule_id="R1",
        engine_version="2.3.3",
        rules_fingerprint="rules-1",
    )
    # Same finding fingerprint cannot survive a content change because the
    # fingerprint embeds the content hash.
    changed = make_result(content_hash="content-v2")
    assert changed.findings[0].fingerprint != finding.fingerprint
    skill = make_skill(changed, content_hash="content-v2")
    store.apply(skill)
    assert skill.findings[0].review_status is ReviewStatus.UNREVIEWED
    db.close()


def test_engine_or_rule_change_expires_review(tmp_path):
    db, result = seeded_db(tmp_path)
    finding = result.findings[0]
    store = ReviewStore(db)
    store.set_review(
        finding_fingerprint=finding.fingerprint,
        status=ReviewStatus.ACKNOWLEDGED,
        note="reviewed",
        reviewer="tester",
        asset_id="asset",
        content_hash="content",
        engine="cisco",
        rule_id="R1",
        engine_version="2.3.3",
        rules_fingerprint="rules-1",
    )
    result.engine_version = "2.3.4"
    skill = make_skill(result)
    store.apply(skill)
    assert skill.findings[0].review_status is ReviewStatus.UNREVIEWED
    assert "engine version changed" in skill.findings[0].metadata["review_stale_reason"]
    db.close()


def test_review_requires_note_and_rejects_unreviewed(tmp_path):
    db, result = seeded_db(tmp_path)
    store = ReviewStore(db)
    with pytest.raises(ValueError):
        store.set_review(
            finding_fingerprint=result.findings[0].fingerprint,
            status=ReviewStatus.ACKNOWLEDGED,
            note="   ",
            reviewer="tester",
            asset_id="asset",
            content_hash="content",
            engine="cisco",
            rule_id="R1",
            engine_version="2.3.3",
            rules_fingerprint="rules-1",
        )
    with pytest.raises(ValueError):
        store.set_review(
            finding_fingerprint=result.findings[0].fingerprint,
            status=ReviewStatus.UNREVIEWED,
            note="x",
            reviewer="tester",
            asset_id="asset",
            content_hash="content",
            engine="cisco",
            rule_id="R1",
            engine_version="2.3.3",
            rules_fingerprint="rules-1",
        )
    db.close()


def test_newest_review_for_a_fingerprint_wins(tmp_path):
    db, result = seeded_db(tmp_path)
    finding = result.findings[0]
    store = ReviewStore(db)
    for status, note in (
        (ReviewStatus.ACKNOWLEDGED, "first look"),
        (ReviewStatus.CONFIRMED_RISK, "second look"),
    ):
        store.set_review(
            finding_fingerprint=finding.fingerprint,
            status=status,
            note=note,
            reviewer="tester",
            asset_id="asset",
            content_hash="content",
            engine="cisco",
            rule_id="R1",
            engine_version="2.3.3",
            rules_fingerprint="rules-1",
        )
    skill = make_skill(result)
    store.apply(skill)
    assert skill.findings[0].review_status is ReviewStatus.CONFIRMED_RISK
    db.close()


def test_review_expiry_expires_record(tmp_path):
    db, result = seeded_db(tmp_path)
    finding = result.findings[0]
    store = ReviewStore(db)
    store.set_review(
        finding_fingerprint=finding.fingerprint,
        status=ReviewStatus.FALSE_POSITIVE,
        note="reviewed",
        reviewer="tester",
        asset_id="asset",
        content_hash="content",
        engine="cisco",
        rule_id="R1",
        engine_version="2.3.3",
        rules_fingerprint="rules-1",
    )
    db.execute(
        "UPDATE skill_reviews SET expires_at = ? WHERE finding_fingerprint = ?",
        ("2000-01-01T00:00:00+00:00", finding.fingerprint),
    )
    db.commit()
    skill = make_skill(result)
    store.apply(skill)
    assert skill.findings[0].review_status is ReviewStatus.UNREVIEWED
    db.close()
