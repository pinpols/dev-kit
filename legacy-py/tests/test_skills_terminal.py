from __future__ import annotations

from skill_helpers import fixture_bytes

from devkit.modules.skills.models import (
    AuditRun,
    Completeness,
    ImpactAssessment,
    SkillAudit,
    SourceAssessment,
    SourceStatus,
    Verdict,
)
from devkit.modules.skills.parsers import parse_cisco
from devkit.modules.skills.terminal import show_summary, summary_lines


def build_run(*, inventory_only: bool) -> AuditRun:
    cisco = parse_cisco(
        fixture_bytes("cisco_info.json"),
        0,
        evidence_path="artifacts/raw/a/cisco.json",
        evidence_sha256="sha-a",
        engine_version="2.3.3",
        rules_fingerprint="rules",
    )
    for finding in cisco.findings:
        finding.ensure_fingerprint("content-a")
    skill = SkillAudit(
        asset_id="a",
        name="demo",
        path="/tmp/demo",
        content_hash="content-a",
        agents=["AgentA"],
        aliases=["/tmp/demo"],
        categories=["用户目录候选"],
        source=SourceAssessment(
            status=SourceStatus.ADVISORY, advisories=["SKILL.md 未声明 license"]
        ),
        impact=ImpactAssessment(impacted_agents=["AgentA"], aliases=["/tmp/demo"]),
        engines={} if inventory_only else {"cisco": cisco},
    )
    return AuditRun(
        run_id="run-test",
        started_at="2026-01-01T00:00:00+00:00",
        finished_at="2026-01-01T00:00:01+00:00",
        scope="1 roots / 1 content-unique skills",
        skills=[skill],
        engine_versions={"cisco": "2.3.3"},
        rules_fingerprints={"cisco": "rules"},
        cache_enabled=not inventory_only,
        inventory_only=inventory_only,
    )


def test_inventory_summary_does_not_claim_risk_or_review():
    run = build_run(inventory_only=True)
    text = "\n".join(summary_lines(run))
    assert "仅盘点" in text
    assert "待复核" not in text
    assert run.review_count == 0
    assert run.skills[0].verdict is Verdict.AUDIT_INCOMPLETE


def test_verbose_plain_output_shows_rule_file_and_fingerprint(capsys):
    run = build_run(inventory_only=False)
    show_summary(run, plain=True, verbose=True)
    out = capsys.readouterr().out
    assert "MANIFEST_MISSING_LICENSE" in out
    assert "SKILL.md" in out
    assert "fingerprint" in out
    assert "提示 INFO 1" in out
    assert "待复核 0" in out
    assert "已复核" not in out


def test_non_verbose_plain_output_hides_details(capsys):
    run = build_run(inventory_only=False)
    show_summary(run, plain=True, verbose=False)
    out = capsys.readouterr().out
    assert "MANIFEST_MISSING_LICENSE" not in out
    assert "fingerprint" not in out


def test_completeness_is_visible_in_summary():
    run = build_run(inventory_only=False)
    assert run.skills[0].completeness is Completeness.COMPLETE
    assert "审计完整 1/1" in "\n".join(summary_lines(run))
