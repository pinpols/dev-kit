from __future__ import annotations

import json

from skill_helpers import EXIT_CODES, fixture_bytes, fixture_json, parse_fixture

from devkit.modules.skills.models import Completeness, RiskLevel, TaskStatus
from devkit.modules.skills.parsers import parse_cisco, parse_nvidia


def test_repeated_parse_of_same_bytes_is_stable():
    first = parse_fixture("nvidia", "nvidia_critical_partial.json").to_dict()
    second = parse_fixture("nvidia", "nvidia_critical_partial.json").to_dict()
    assert first == second


def test_cisco_info_is_advisory_not_risk():
    result = parse_fixture("cisco", "cisco_info.json")
    assert result.status is TaskStatus.OK
    assert result.completeness is Completeness.COMPLETE
    assert result.risk_level is RiskLevel.NONE
    assert len(result.findings) == 1
    assert result.advisory_findings[0].rule_id == "MANIFEST_MISSING_LICENSE"
    assert result.risk_findings == []
    assert result.engine_safe_flag is True


def test_cisco_low_plus_info_keeps_risk_and_advisory_separate():
    result = parse_fixture("cisco", "cisco_low_info.json")
    assert result.risk_level is RiskLevel.LOW
    assert len(result.risk_findings) == 1
    assert len(result.advisory_findings) == 1
    assert result.finding_max_severity == "LOW"


def test_cisco_clean_has_no_risk():
    result = parse_fixture("cisco", "cisco_clean.json")
    assert result.risk_level is RiskLevel.NONE
    assert result.findings == []
    assert result.completeness is Completeness.COMPLETE


def test_cisco_truncated_is_parse_error_and_unknown_risk():
    result = parse_fixture("cisco", "cisco_truncated.json")
    assert result.status is TaskStatus.PARSE_ERROR
    assert result.completeness is Completeness.FAILED
    assert result.risk_level is RiskLevel.UNKNOWN
    assert "invalid JSON" in result.error


def test_cisco_exit_one_with_report_is_completed_but_recorded():
    result = parse_cisco(
        fixture_bytes("cisco_low_info.json"), 1, content_hash="hash"
    )
    assert result.status is TaskStatus.OK
    assert result.exit_code == 1
    assert result.completeness is Completeness.COMPLETE
    assert any("退出码 1" in warning for warning in result.engine_warnings)


def test_cisco_config_error_is_failed():
    result = parse_cisco(fixture_bytes("cisco_info.json"), 2)
    assert result.status is TaskStatus.CONFIG_ERROR
    assert result.completeness is Completeness.FAILED
    assert result.risk_level is RiskLevel.UNKNOWN


def test_cisco_missing_required_field_is_schema_mismatch():
    result = parse_cisco(json.dumps({"findings": []}).encode(), 0)
    assert result.status is TaskStatus.SCHEMA_MISMATCH
    assert "skill_name" in result.error


def test_cisco_multi_skill_report_is_schema_mismatch():
    payload = {"scan_results": [{"findings": []}, {"findings": []}]}
    result = parse_cisco(json.dumps(payload).encode(), 0)
    assert result.status is TaskStatus.SCHEMA_MISMATCH
    assert "multi-skill" in result.error


def test_cisco_unknown_severity_degrades_completeness():
    payload = {
        "skill_name": "x",
        "is_safe": True,
        "max_severity": "SAFE",
        "findings_count": 1,
        "findings": [
            {
                "rule_id": "R1",
                "category": "x",
                "severity": "SOMETHING_NEW",
                "title": "new rule",
            }
        ],
    }
    result = parse_cisco(json.dumps(payload).encode(), 0)
    assert result.findings[0].normalized_severity == "UNKNOWN"
    assert result.completeness is Completeness.PARTIAL
    assert result.risk_level is RiskLevel.UNKNOWN
    assert result.findings[0].disposition.value == "UNKNOWN"


def test_cisco_count_mismatch_is_recorded():
    payload = fixture_json("cisco_info.json")
    payload["findings_count"] = 99
    result = parse_cisco(json.dumps(payload).encode(), 0)
    assert any("findings_count=99" in warning for warning in result.engine_warnings)


def test_nvidia_exit_one_valid_report_is_high_risk_not_failure():
    result = parse_fixture("nvidia", "nvidia_critical_partial.json")
    assert result.exit_code == EXIT_CODES["nvidia_critical_partial.json"] == 1
    assert result.status is TaskStatus.OK
    assert result.completeness is Completeness.PARTIAL
    assert result.risk_level is RiskLevel.CRITICAL
    assert result.risk_score == 100
    assert result.recommendation == "DO_NOT_INSTALL"
    assert result.issue_max_severity == "HIGH"
    assert result.finding_max_severity == "HIGH"
    assert len(result.findings) == 8
    assert any("覆盖不完整" in result.completeness_detail for _ in [0])


def test_nvidia_medium_score_can_contain_high_findings():
    result = parse_fixture("nvidia", "nvidia_medium_high.json")
    assert result.risk_level is RiskLevel.MEDIUM
    assert result.risk_score == 26
    assert result.finding_max_severity == "HIGH"
    assert result.completeness is Completeness.COMPLETE


def test_nvidia_low_score_with_high_finding_keeps_band():
    result = parse_fixture("nvidia", "nvidia_low_high.json")
    assert result.risk_level is RiskLevel.LOW
    assert result.risk_score == 13
    assert result.recommendation == "SAFE"
    assert result.finding_max_severity == "HIGH"


def test_nvidia_clean_is_none_despite_low_band():
    result = parse_fixture("nvidia", "nvidia_clean.json")
    assert result.risk_level is RiskLevel.NONE
    assert result.risk_score == 0
    assert result.findings == []


def test_nvidia_execution_failed_is_exit_error():
    payload = fixture_json("nvidia_clean.json")
    payload["execution_successful"] = False
    result = parse_nvidia(json.dumps(payload).encode(), 1)
    assert result.status is TaskStatus.EXIT_ERROR
    assert result.completeness is Completeness.FAILED
    assert result.risk_level is RiskLevel.UNKNOWN


def test_nvidia_missing_risk_assessment_is_schema_mismatch():
    payload = fixture_json("nvidia_clean.json")
    payload.pop("risk_assessment")
    result = parse_nvidia(json.dumps(payload).encode(), 0)
    assert result.status is TaskStatus.SCHEMA_MISMATCH
    assert "risk_assessment" in result.error


def test_nvidia_unknown_severity_degrades_completeness():
    payload = fixture_json("nvidia_medium_high.json")
    payload["issues"][0]["severity"] = "BRAND_NEW_LEVEL"
    result = parse_nvidia(json.dumps(payload).encode(), 0)
    assert result.findings[0].normalized_severity == "UNKNOWN"
    assert result.completeness is Completeness.PARTIAL


def test_nvidia_suppressed_count_mismatch_is_recorded():
    payload = fixture_json("nvidia_clean.json")
    payload["suppressed_count"] = 3
    result = parse_nvidia(json.dumps(payload).encode(), 0)
    assert any("suppressed_count=3" in warning for warning in result.engine_warnings)


def test_nvidia_missing_completeness_is_partial():
    payload = fixture_json("nvidia_clean.json")
    payload.pop("analysis_completeness")
    result = parse_nvidia(json.dumps(payload).encode(), 0)
    assert result.completeness is Completeness.PARTIAL
    assert "analysis_completeness" in result.completeness_detail


def test_nvidia_exit_two_is_execution_error():
    result = parse_nvidia(fixture_bytes("nvidia_clean.json"), 2)
    assert result.status is TaskStatus.EXIT_ERROR
    assert result.completeness is Completeness.FAILED
    assert result.risk_level is RiskLevel.UNKNOWN
