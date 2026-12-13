from __future__ import annotations

from skill_helpers import fixture_bytes

from devkit.modules.skills.models import (
    Completeness,
    EngineResult,
    Finding,
    ImpactAssessment,
    ReviewStatus,
    RiskLevel,
    SkillAudit,
    SourceAssessment,
    SourceStatus,
    TaskStatus,
    Verdict,
    finding_fingerprint,
)
from devkit.modules.skills.parsers import parse_cisco, parse_nvidia


def engine(engine: str, findings: list[Finding], **kwargs) -> EngineResult:
    result = EngineResult(
        engine=engine,
        display_name=engine,
        status=kwargs.pop("status", TaskStatus.OK),
        completeness=kwargs.pop("completeness", Completeness.COMPLETE),
        findings=findings,
        **kwargs,
    )
    for finding in findings:
        finding.ensure_fingerprint("content")
    return result


def finding(severity: str, *, rule: str = "R1", line: int = 1) -> Finding:
    return Finding(
        engine="cisco",
        rule_id=rule,
        category="test",
        severity=severity,
        title="title",
        file="SKILL.md",
        line=line,
        snippet="match",
    )


def skill(engines: dict[str, EngineResult], **kwargs) -> SkillAudit:
    return SkillAudit(
        asset_id=kwargs.pop("asset_id", "asset"),
        name=kwargs.pop("name", "demo"),
        path="/tmp/demo",
        content_hash=kwargs.pop("content_hash", "content"),
        agents=kwargs.pop("agents", ["A"]),
        aliases=kwargs.pop("aliases", ["/tmp/demo"]),
        categories=kwargs.pop("categories", ["用户目录候选"]),
        source=kwargs.pop("source", SourceAssessment(status=SourceStatus.VERIFIED_LOCAL)),
        impact=kwargs.pop("impact", ImpactAssessment()),
        engines=engines,
        **kwargs,
    )


def test_info_only_is_advisory_not_risk():
    result = engine("cisco", [finding("INFO")])
    audit = skill({"cisco": result})
    assert audit.risk_level is RiskLevel.NONE
    assert audit.advisory_count == 1
    assert audit.unreviewed_count == 0
    assert audit.verdict is Verdict.ADVISORY_ONLY
    assert audit.review_required is False


def test_clean_both_engines_is_no_risk_reported():
    audit = skill(
        {
            "cisco": engine("cisco", []),
            "nvidia": engine("nvidia", [], risk_score=0, completeness=Completeness.COMPLETE),
        }
    )
    assert audit.risk_level is RiskLevel.NONE
    assert audit.divergent is False
    assert audit.verdict is Verdict.NO_RISK_REPORTED


def test_dual_engine_divergence_requires_review_not_pass():
    cisco = parse_cisco(fixture_bytes("cisco_clean.json"), 0, content_hash="content")
    nvidia = parse_nvidia(
        fixture_bytes("nvidia_critical_partial.json"), 1, content_hash="content"
    )
    for item in [*cisco.findings, *nvidia.findings]:
        item.ensure_fingerprint("content")
    audit = skill({"cisco": cisco, "nvidia": nvidia})
    assert audit.divergent is True
    assert audit.review_required is True
    assert audit.verdict is Verdict.REVIEW_REQUIRED
    assert audit.risk_level is RiskLevel.CRITICAL
    assert audit.completeness is Completeness.PARTIAL


def test_parse_failure_is_audit_incomplete():
    failed = EngineResult(
        engine="cisco",
        display_name="Cisco",
        status=TaskStatus.PARSE_ERROR,
        completeness=Completeness.FAILED,
    )
    audit = skill({"cisco": failed})
    assert audit.risk_level is RiskLevel.UNKNOWN
    assert audit.completeness is Completeness.FAILED
    assert audit.verdict is Verdict.AUDIT_INCOMPLETE
    assert audit.review_required is True


def test_false_positive_removes_effective_risk_but_keeps_raw_finding():
    result = engine("cisco", [finding("HIGH")])
    result.findings[0].review_status = ReviewStatus.FALSE_POSITIVE
    audit = skill({"cisco": result})
    assert len(audit.findings) == 1
    assert audit.risk_findings == []
    assert audit.review_required is False


def test_fingerprint_stable_across_order_and_ignores_severity():
    first = finding_fingerprint(
        engine="cisco", rule_id="R1", file="SKILL.md", line=3, match="a  b", content_hash="x"
    )
    second = finding_fingerprint(
        engine="cisco", rule_id="R1", file="SKILL.md", line=3, match="a b", content_hash="x"
    )
    assert first == second


def test_fingerprint_changes_with_content_rule_file_and_line():
    base = finding_fingerprint(
        engine="cisco", rule_id="R1", file="SKILL.md", line=3, match="m", content_hash="x"
    )
    assert base != finding_fingerprint(
        engine="cisco", rule_id="R1", file="SKILL.md", line=3, match="m", content_hash="y"
    )
    assert base != finding_fingerprint(
        engine="cisco", rule_id="R2", file="SKILL.md", line=3, match="m", content_hash="x"
    )
    assert base != finding_fingerprint(
        engine="cisco", rule_id="R1", file="other.md", line=3, match="m", content_hash="x"
    )
    assert base != finding_fingerprint(
        engine="cisco", rule_id="R1", file="SKILL.md", line=4, match="m", content_hash="x"
    )


def test_shared_impact_raises_review_priority_for_medium():
    result = engine("nvidia", [finding("MEDIUM")], engine_summary_severity="MEDIUM")
    audit = skill(
        {"nvidia": result},
        impact=ImpactAssessment(shared=True, impacted_agents=["A", "B"]),
    )
    assert audit.review_required is True
    assert audit.verdict is Verdict.REVIEW_REQUIRED


def test_partial_coverage_is_review_required():
    result = engine("nvidia", [finding("LOW")], completeness=Completeness.PARTIAL)
    audit = skill({"nvidia": result})
    assert audit.review_required is True
    assert audit.verdict is Verdict.REVIEW_REQUIRED


def test_failed_completeness_forces_unknown_risk_even_with_findings():
    result = engine(
        "nvidia",
        [finding("LOW")],
        status=TaskStatus.PARTIAL,
        completeness=Completeness.FAILED,
    )
    audit = skill({"nvidia": result})
    assert result.risk_level is RiskLevel.UNKNOWN
    assert audit.risk_level is RiskLevel.UNKNOWN
    assert audit.review_required is True


def test_unknown_severity_forces_unknown_risk():
    result = engine("cisco", [finding("SOMETHING")])
    audit = skill({"cisco": result})
    assert result.risk_level is RiskLevel.UNKNOWN
    assert audit.risk_level is RiskLevel.UNKNOWN
    assert audit.review_required is True


def test_inventory_only_asset_is_not_a_review_item():
    asset = SkillAudit(
        asset_id="asset",
        name="demo",
        path="/tmp/demo",
        content_hash="content",
        agents=["A"],
        aliases=["/tmp/demo"],
        categories=["用户目录候选"],
        source=SourceAssessment(status=SourceStatus.VERIFIED_LOCAL),
        impact=ImpactAssessment(
            impacted_agents=["A", "B"],
            aliases=["/tmp/demo", "/tmp/other/demo"],
            shared=True,
        ),
        engines={},
    )
    assert asset.risk_level is RiskLevel.UNKNOWN
    assert asset.completeness is Completeness.NOT_RUN
    assert asset.review_required is False
    assert asset.verdict is Verdict.AUDIT_INCOMPLETE


def test_critical_finding_cannot_be_downgraded_by_nvidia_band():
    result = engine(
        "nvidia",
        [finding("CRITICAL")],
        engine_summary_severity="LOW",
        risk_score=13,
    )
    assert result.risk_level is RiskLevel.CRITICAL
