from __future__ import annotations

import csv
from pathlib import Path

from skill_helpers import fixture_bytes

from devkit.modules.skills.models import (
    AuditRun,
    Disposition,
    Finding,
    ImpactAssessment,
    SkillAudit,
    SourceAssessment,
    SourceStatus,
    Verdict,
)
from devkit.modules.skills.parsers import parse_cisco, parse_nvidia
from devkit.modules.skills.report import create_run_dir, write_reports


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def test_report_separates_axes_escapes_and_keeps_info_out_of_risk(tmp_path):
    cisco = parse_cisco(
        fixture_bytes("cisco_info.json"), 0, evidence_path="artifacts/raw/a/cisco.json", evidence_sha256="sha-a"
    )
    for finding in cisco.findings:
        finding.ensure_fingerprint("hash-a")
    cisco.suppressed.append(
        Finding(
            engine="cisco",
            rule_id="SUPPRESSED_RULE",
            category="cat",
            severity="LOW",
            title="suppressed <b>thing</b>",
            file="SKILL.md",
            line=2,
            snippet="s",
        )
    )
    for finding in cisco.suppressed:
        finding.ensure_fingerprint("hash-a")
    nvidia = parse_nvidia(
        fixture_bytes("nvidia_critical_partial.json"),
        1,
        evidence_path="artifacts/raw/b/nvidia.json",
        evidence_sha256="sha-b",
    )
    for finding in nvidia.findings:
        finding.ensure_fingerprint("hash-b")

    unsafe_name = "<script>alert(1)</script>|pipe"
    skills = [
        SkillAudit(
            asset_id="a",
            name=unsafe_name,
            path="/tmp/<b>a</b>",
            content_hash="hash-a",
            agents=["<img src=x>"],
            aliases=["/tmp/a"],
            categories=["用户目录候选"],
            source=SourceAssessment(
                status=SourceStatus.ADVISORY,
                advisories=["missing license <x>"],
            ),
            impact=ImpactAssessment(
                impacted_agents=["<img src=x>"], aliases=["/tmp/a"], shared=False
            ),
            engines={"cisco": cisco},
        ),
        SkillAudit(
            asset_id="b",
            name="critical",
            path="/tmp/b",
            content_hash="hash-b",
            agents=["AgentB"],
            aliases=["/tmp/b"],
            categories=["用户目录候选"],
            source=SourceAssessment(status=SourceStatus.VERIFIED_LOCAL),
            impact=ImpactAssessment(
                impacted_agents=["AgentB"], aliases=["/tmp/b"], shared=False
            ),
            engines={"nvidia": nvidia},
        ),
    ]
    run = AuditRun(
        run_id="run-test",
        started_at="2026-01-01T00:00:00+00:00",
        finished_at="2026-01-01T00:00:01+00:00",
        scope="test",
        skills=skills,
        engine_versions={"cisco": "2.3.3", "nvidia": "2.13.9"},
        rules_fingerprints={"cisco": "r1", "nvidia": "r2"},
        cache_enabled=True,
        cache_hits=1,
        coverage=[
            {
                "agent": "A",
                "path": "/tmp/a",
                "status": "OK",
                "skills": 1,
                "warnings": [],
            }
        ],
    )
    run_dir = create_run_dir(tmp_path)
    write_reports(run, run_dir)

    for name in (
        "index.html",
        "summary.md",
        "results.csv",
        "findings.csv",
        "coverage.csv",
        "impact.csv",
        "reviews.csv",
        "suppressed.csv",
        "evidence.csv",
        "artifacts/audit.json",
    ):
        assert (run_dir / name).is_file(), name

    html = (run_dir / "index.html").read_text(encoding="utf-8")
    assert "<script>alert(1)</script>" not in html
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html
    assert "<img src=x>" not in html
    assert "&lt;img src=x&gt;" in html
    assert "风险等级是检查结果，不是恶意判定" in html

    summary = (run_dir / "summary.md").read_text(encoding="utf-8")
    assert "<script>" not in summary
    assert "\\|pipe" in summary
    assert "提示 INFO" in summary
    assert "被策略抑制" in summary
    assert "SUPPRESSED_RULE" in summary

    findings = read_csv(run_dir / "findings.csv")
    assert len(findings) == 1 + len(nvidia.findings)
    info_rows = [row for row in findings if row["severity"] == "INFO"]
    assert info_rows and info_rows[0]["raw_disposition"] == Disposition.ADVISORY.value
    assert all(row["raw_disposition"] != "RISK" for row in info_rows)

    suppressed = read_csv(run_dir / "suppressed.csv")
    assert len(suppressed) == 1
    assert suppressed[0]["rule_id"] == "SUPPRESSED_RULE"

    impact = read_csv(run_dir / "impact.csv")
    assert len(impact) == 1 + len(nvidia.findings)
    assert {"content_hash", "engine", "rule_id", "review_status"} <= set(impact[0])
    assert all(row["impacted_agents"] for row in impact)

    results = read_csv(run_dir / "results.csv")
    assert len(results) == 2
    risky = [row for row in results if row["risk_level"] == "CRITICAL"]
    assert len(risky) == 1
    info_only = next(row for row in results if row["skill"] == unsafe_name)
    assert info_only["risk_level"] == "NONE"
    assert info_only["verdict"] == Verdict.ADVISORY_ONLY.value
    assert info_only["advisory_count"] == "1"

    coverage = read_csv(run_dir / "coverage.csv")
    assert {row["type"] for row in coverage} == {"directory", "engine"}
    assert any(row["engine"] == "cisco" for row in coverage)

    evidence = read_csv(run_dir / "evidence.csv")
    assert len(evidence) == 2
    assert {row["engine"] for row in evidence} == {"cisco", "nvidia"}
    assert all("evidence_path" in row for row in evidence)
    assert all(row["evidence_sha256"] for row in evidence)

    risk_assets = {
        row["asset_id"] for row in findings if row["raw_disposition"] == "RISK"
    }
    assert risk_assets == {"b"}
    assert {row["asset_id"] for row in results if row["risk_level"] == "CRITICAL"} == {"b"}

    audit = (run_dir / "artifacts" / "audit.json").read_text(encoding="utf-8")
    assert '"risk_level": "CRITICAL"' in audit
    assert '"advisory_count": 1' in audit
