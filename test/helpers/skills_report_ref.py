"""Python reference for the TS report cross-check (test/skills-report.test.ts).

Usage: uv run --no-sync python test/helpers/skills_report_ref.py <base_dir> <full|inventory>
Prints the created run directory.  The fixture must stay in sync with
buildCrossRun() in test/skills-report.test.ts.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "legacy-py" / "tests"))
sys.path.insert(0, str(ROOT / "legacy-py" / "src"))

from skill_helpers import fixture_bytes  # noqa: E402

from devkit.modules.skills.models import (  # noqa: E402
    AuditRun,
    Finding,
    ImpactAssessment,
    ReviewStatus,
    SkillAudit,
    SourceAssessment,
    SourceStatus,
)
from devkit.modules.skills.parsers import parse_cisco, parse_nvidia  # noqa: E402
from devkit.modules.skills.report import create_run_dir, write_reports  # noqa: E402


def build(inventory_only: bool) -> AuditRun:
    cisco = parse_cisco(
        fixture_bytes("cisco_info.json"), 0,
        evidence_path="artifacts/raw/a/cisco.json", evidence_sha256="sha-a",
        engine_version="2.3.3", rules_fingerprint="r1",
    )
    cisco.suppressed.append(
        Finding(
            engine="cisco", rule_id="SUPPRESSED_RULE", category="cat", severity="LOW",
            title="suppressed <b>thing</b>|x", file="SKILL.md", line=2, snippet="s",
        )
    )
    for finding in [*cisco.findings, *cisco.suppressed]:
        finding.ensure_fingerprint("hash-a")
    nvidia = parse_nvidia(
        fixture_bytes("nvidia_critical_partial.json"), 1,
        evidence_path="artifacts/raw/b/nvidia.json", evidence_sha256="sha-b",
        engine_version="2.13.9", rules_fingerprint="r2",
    )
    for finding in nvidia.findings:
        finding.ensure_fingerprint("hash-b")
    nvidia.findings[0].review_status = ReviewStatus.CONFIRMED_RISK
    nvidia.findings[0].metadata["review_stale_reason"] = "stale <x>, \"q\""
    outside = parse_cisco(
        fixture_bytes("cisco_low_info.json"), 0,
        evidence_path="/outside/dir/c.json", evidence_sha256="sha-c",
        engine_version="2.3.3", rules_fingerprint="r1",
    )
    for finding in outside.findings:
        finding.ensure_fingerprint("hash-c")
    skills = [
        SkillAudit(
            asset_id="a", name="<script>alert(1)</script>|pipe `tick` [x]", path="/tmp/<b>a</b>",
            content_hash="hash-a", agents=["<img src=x>", "Zed"], aliases=["/tmp/a", "/tmp/a2"],
            categories=["用户目录候选", "b,c"],
            source=SourceAssessment(status=SourceStatus.ADVISORY, advisories=["missing license <x>"]),
            impact=ImpactAssessment(impacted_agents=["<img src=x>"], aliases=["/tmp/a"], shared=True),
            engines={} if inventory_only else {"cisco": cisco},
        ),
        SkillAudit(
            asset_id="b", name="critical", path="/tmp/b", content_hash="hash-b",
            agents=["AgentB"], aliases=["/tmp/b"], categories=[],
            source=SourceAssessment(status=SourceStatus.VERIFIED_LOCAL, reasons=["r1", "r|2"]),
            impact=ImpactAssessment(impacted_agents=["AgentB"], aliases=["/tmp/b"]),
            engines={} if inventory_only else {"nvidia": nvidia},
        ),
        SkillAudit(
            asset_id="c", name='=HYPERLINK("http://x")', path="/tmp/c\nline2", content_hash=None,
            agents=[], aliases=[], categories=[],
            source=SourceAssessment(status=SourceStatus.UNKNOWN),
            impact=ImpactAssessment(),
            engines={},
        ),
        SkillAudit(
            asset_id="d", name="Éclair 汉字", path="/tmp/d", content_hash="hash-d",
            agents=["Ag,ent"], aliases=[], categories=["+plus"],
            source=SourceAssessment(status=SourceStatus.VERIFIED_LOCAL),
            impact=ImpactAssessment(impacted_agents=["Ag,ent"]),
            engines={} if inventory_only else {"cisco": outside},
        ),
    ]
    return AuditRun(
        run_id="run-<test>", started_at="2026-01-01T00:00:00+00:00",
        finished_at=None if inventory_only else "2026-01-01T00:00:01+00:00",
        scope="test & scope", skills=skills,
        engine_versions={"nvidia": "2.13.9", "cisco": "2.3.3"},
        rules_fingerprints={"cisco": "r1", "nvidia": "r2"},
        cache_enabled=not inventory_only, cache_hits=1, inventory_only=inventory_only,
        coverage=[
            {"agent": "A", "path": "/tmp/a", "status": "OK", "skills": 1, "warnings": ["w1", "w|2"]},
            {"agent": "B<", "path": "/tmp/b", "status": "ERR\nx", "skills": 0, "warnings": []},
        ],
    )


if __name__ == "__main__":
    base = Path(sys.argv[1])
    run = build(sys.argv[2] == "inventory")
    run_dir = create_run_dir(base)
    write_reports(run, run_dir)
    print(run_dir)
