"""Dedicated parsers for the two supported scanners.

Each parser reads bytes plus the real exit code.  It never invents findings,
never maps an unknown severity to NONE, and keeps parse errors auditable.
"""
from __future__ import annotations

import json
import re
from typing import Any

from devkit.modules.skills.models import (
    Completeness,
    EngineResult,
    Finding,
    TaskStatus,
    max_severity,
    severity_from,
)

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean_text(value: Any, limit: int = 2000) -> str:
    if value is None:
        return ""
    text = str(value)
    text = _ANSI_RE.sub("", text)
    text = _CONTROL_RE.sub("", text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if len(text) > limit:
        return text[: limit - 1] + "…"
    return text


def _decode(raw: bytes) -> tuple[dict[str, Any] | None, str]:
    if not raw:
        return None, "empty artifact"
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        return None, f"artifact is not valid UTF-8: {exc}"
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        return None, f"invalid JSON at line {exc.lineno} column {exc.colno}: {exc.msg}"
    if not isinstance(data, dict):
        return None, f"top-level JSON must be an object, got {type(data).__name__}"
    return data, ""


def _base_result(engine: str, display_name: str, **kwargs: Any) -> EngineResult:
    return EngineResult(engine=engine, display_name=display_name, **kwargs)


def _mark_parse_failure(result: EngineResult, message: str, status: TaskStatus) -> EngineResult:
    result.status = status
    result.completeness = Completeness.FAILED
    result.completeness_detail = message
    result.error = message
    result.exit_code = result.exit_code
    return result


def _finding(
    *,
    engine: str,
    rule_id: str,
    category: str,
    severity: str,
    title: str,
    description: str = "",
    file: str = "",
    line: int | None = None,
    snippet: str = "",
    remediation: str = "",
    confidence: float | None = None,
    analyzer: str = "",
    evidence_ref: str = "",
    metadata: dict[str, Any] | None = None,
) -> Finding:
    return Finding(
        engine=engine,
        rule_id=clean_text(rule_id, 200) or "UNKNOWN_RULE",
        category=clean_text(category, 200) or "unknown",
        severity=severity or "UNKNOWN",
        title=clean_text(title, 500) or "（引擎未提供标题）",
        description=clean_text(description, 2000),
        file=clean_text(file, 500),
        line=line if isinstance(line, int) else None,
        snippet=clean_text(snippet, 1000),
        remediation=clean_text(remediation, 2000),
        confidence=confidence,
        analyzer=clean_text(analyzer, 100),
        evidence_ref=evidence_ref,
        metadata=metadata or {},
    )


# ---------------------------------------------------------------------------
# Cisco
# ---------------------------------------------------------------------------


def parse_cisco(
    raw: bytes,
    exit_code: int | None,
    *,
    engine_version: str = "UNKNOWN",
    rules_fingerprint: str = "UNKNOWN",
    evidence_path: str = "",
    evidence_sha256: str = "",
    command: list[str] | None = None,
    scan_depth: dict[str, Any] | None = None,
    content_hash: str | None = None,
    stderr: str = "",
) -> EngineResult:
    result = _base_result(
        "cisco",
        "Cisco Skill Scanner",
        engine_version=engine_version,
        rules_fingerprint=rules_fingerprint,
        exit_code=exit_code,
        evidence_path=evidence_path,
        evidence_sha256=evidence_sha256,
        command=list(command or []),
        scan_depth=dict(scan_depth or {}),
    )
    data, error = _decode(raw)
    if data is None:
        return _mark_parse_failure(result, error, TaskStatus.PARSE_ERROR)

    # A scan-all report may be passed by mistake.  Only accept a single,
    # unambiguous result; otherwise degrade instead of guessing.
    if "scan_results" in data:
        results = data.get("scan_results")
        if not isinstance(results, list) or len(results) != 1 or not isinstance(results[0], dict):
            return _mark_parse_failure(
                result,
                "received a multi-skill Cisco report where one skill result was required",
                TaskStatus.SCHEMA_MISMATCH,
            )
        data = results[0]

    required = ("skill_name", "is_safe", "max_severity", "findings")
    missing = [key for key in required if key not in data]
    if missing:
        return _mark_parse_failure(
            result,
            "Cisco JSON missing required field(s): " + ", ".join(missing),
            TaskStatus.SCHEMA_MISMATCH,
        )
    if not isinstance(data.get("findings"), list):
        return _mark_parse_failure(
            result, "Cisco findings field is not a list", TaskStatus.SCHEMA_MISMATCH
        )
    if exit_code == 2:
        return _mark_parse_failure(
            result, "Cisco scanner configuration error (exit 2)", TaskStatus.CONFIG_ERROR
        )
    if exit_code == 130:
        return _mark_parse_failure(result, "Cisco scan interrupted", TaskStatus.INTERRUPTED)
    if exit_code not in (0, 1, None):
        return _mark_parse_failure(
            result, f"unexpected Cisco exit code {exit_code} with a parseable report",
            TaskStatus.EXIT_ERROR,
        )

    result.engine_safe_flag = bool(data.get("is_safe"))
    result.engine_summary_severity = severity_from(data.get("max_severity")) or "UNKNOWN"
    declared_count = data.get("findings_count")
    if isinstance(declared_count, int) and declared_count != len(data["findings"]):
        result.engine_warnings.append(
            f"findings_count={declared_count} 与 findings 数组长度 {len(data['findings'])} 不一致"
        )

    findings: list[Finding] = []
    for item in data["findings"]:
        if not isinstance(item, dict):
            result.engine_warnings.append("Cisco findings 中存在非对象条目，已跳过并降低完整性")
            result.completeness = Completeness.PARTIAL
            continue
        severity = severity_from(item.get("severity"))
        if severity is None or severity == "UNKNOWN":
            result.engine_warnings.append(
                f"Cisco 规则 {item.get('rule_id', '?')} 返回未知严重度 {item.get('severity')!r}"
            )
            severity = "UNKNOWN"
            result.completeness = Completeness.PARTIAL
        findings.append(
            _finding(
                engine="cisco",
                rule_id=str(item.get("rule_id") or item.get("id") or ""),
                category=str(item.get("category") or "unknown"),
                severity=severity,
                title=str(item.get("title") or item.get("description") or item.get("rule_id") or ""),
                description=str(item.get("description") or ""),
                file=str(item.get("file_path") or ""),
                line=item.get("line_number"),
                snippet=str(item.get("snippet") or ""),
                remediation=str(item.get("remediation") or ""),
                analyzer=str(item.get("analyzer") or ""),
                evidence_ref=evidence_path,
                metadata={
                    "engine_finding_id": item.get("id"),
                    "engine_rule_id": item.get("rule_id"),
                    "engine_metadata": item.get("metadata") if isinstance(item.get("metadata"), dict) else {},
                },
            )
        )
    result.findings = findings

    for item in data.get("suppressed_findings") or []:
        if not isinstance(item, dict):
            continue
        result.suppressed.append(
            _finding(
                engine="cisco",
                rule_id=str(item.get("rule_id") or item.get("id") or ""),
                category=str(item.get("category") or "unknown"),
                severity=severity_from(item.get("severity")) or "UNKNOWN",
                title=str(item.get("title") or item.get("description") or ""),
                file=str(item.get("file_path") or ""),
                line=item.get("line_number"),
                snippet=str(item.get("snippet") or ""),
                evidence_ref=evidence_path,
                metadata={"suppressed": True},
            )
        )

    analyzers_failed = data.get("analyzers_failed")
    if isinstance(analyzers_failed, list) and analyzers_failed:
        result.engine_warnings.append(f"Cisco 自述 {len(analyzers_failed)} 个分析器失败")
        result.completeness = Completeness.PARTIAL
        result.completeness_detail = "分析器失败: " + ", ".join(
            str(x.get("analyzer", x)) if isinstance(x, dict) else str(x)
            for x in analyzers_failed[:10]
        )

    if exit_code == 1:
        # DevKit never passes --fail-on-* flags.  A parseable report plus exit 1
        # means the scanner finished but reported a gate/process anomaly.  The
        # design treats this as a completed scan with an explicit exit record;
        # analyzer failures or unknown severities above still keep PARTIAL.
        result.status = TaskStatus.OK
        result.engine_warnings.append(
            "Cisco 退出码 1 且存在可解析报告；DevKit 未启用 gate，按完成处理并保留 exit=1"
        )
        if result.completeness is Completeness.NOT_RUN:
            result.completeness = Completeness.COMPLETE
        result.completeness_detail = (
            result.completeness_detail or "退出码 1；需人工核对原始日志"
        )
    else:
        result.status = TaskStatus.OK
        if result.completeness is Completeness.NOT_RUN:
            result.completeness = Completeness.COMPLETE

    result.finding_max_severity = max_severity(f.severity for f in findings)
    scan_meta = data.get("scan_metadata") if isinstance(data.get("scan_metadata"), dict) else {}
    result.raw_meta = {
        "policy_name": scan_meta.get("policy_name"),
        "policy_version": scan_meta.get("policy_version"),
        "policy_fingerprint_sha256": scan_meta.get("policy_fingerprint_sha256"),
        "analyzers_used": data.get("analyzers_used") or [],
        "analyzers_failed": analyzers_failed or [],
        "timestamp": data.get("timestamp"),
        "skill_name": data.get("skill_name"),
        "stderr": clean_text(stderr, 500),
    }
    return result


# ---------------------------------------------------------------------------
# NVIDIA
# ---------------------------------------------------------------------------


def parse_nvidia(
    raw: bytes,
    exit_code: int | None,
    *,
    engine_version: str = "UNKNOWN",
    rules_fingerprint: str = "UNKNOWN",
    evidence_path: str = "",
    evidence_sha256: str = "",
    command: list[str] | None = None,
    scan_depth: dict[str, Any] | None = None,
    content_hash: str | None = None,
    stderr: str = "",
) -> EngineResult:
    result = _base_result(
        "nvidia",
        "NVIDIA SkillSpector",
        engine_version=engine_version,
        rules_fingerprint=rules_fingerprint,
        exit_code=exit_code,
        evidence_path=evidence_path,
        evidence_sha256=evidence_sha256,
        command=list(command or []),
        scan_depth=dict(scan_depth or {}),
    )
    data, error = _decode(raw)
    if data is None:
        return _mark_parse_failure(result, error, TaskStatus.PARSE_ERROR)

    missing = [key for key in ("skill", "risk_assessment", "issues") if key not in data]
    if missing:
        return _mark_parse_failure(
            result,
            "NVIDIA JSON missing required field(s): " + ", ".join(missing),
            TaskStatus.SCHEMA_MISMATCH,
        )
    risk = data.get("risk_assessment")
    if not isinstance(risk, dict):
        return _mark_parse_failure(
            result, "NVIDIA risk_assessment is not an object", TaskStatus.SCHEMA_MISMATCH
        )
    if not isinstance(data.get("issues"), list):
        return _mark_parse_failure(
            result, "NVIDIA issues field is not a list", TaskStatus.SCHEMA_MISMATCH
        )

    execution_successful = data.get("execution_successful", True)
    if execution_successful is False:
        message = "NVIDIA execution_successful=false; scan did not complete"
        return _mark_parse_failure(result, message, TaskStatus.EXIT_ERROR)
    if exit_code == 2:
        return _mark_parse_failure(
            result, "NVIDIA scanner execution/configuration error (exit 2)",
            TaskStatus.EXIT_ERROR,
        )
    if exit_code == 130:
        return _mark_parse_failure(result, "NVIDIA scan interrupted", TaskStatus.INTERRUPTED)
    if exit_code not in (0, 1, None):
        return _mark_parse_failure(
            result, f"unexpected NVIDIA exit code {exit_code} with a parseable report",
            TaskStatus.EXIT_ERROR,
        )

    score = risk.get("score")
    result.risk_score = score if isinstance(score, int) else None
    result.engine_summary_severity = severity_from(risk.get("severity")) or "UNKNOWN"
    result.recommendation = clean_text(risk.get("recommendation"), 100) or None
    result.issue_max_severity = severity_from(risk.get("max_issue_severity")) or "UNKNOWN"

    completeness = data.get("analysis_completeness")
    completeness_detail_parts: list[str] = []
    if not isinstance(completeness, dict):
        result.completeness = Completeness.PARTIAL
        completeness_detail_parts.append("analysis_completeness 缺失")
    else:
        is_complete = completeness.get("is_complete")
        status_text = str(completeness.get("status") or "")
        coverage = completeness.get("coverage_percent")
        if is_complete is False or status_text in {"partial", "incomplete"}:
            result.completeness = Completeness.PARTIAL
            completeness_detail_parts.append(
                f"NVIDIA 自述覆盖不完整: status={status_text or '?'}, coverage={coverage}%"
            )
        elif isinstance(coverage, (int, float)) and coverage < 100:
            result.completeness = Completeness.PARTIAL
            completeness_detail_parts.append(f"覆盖率 {coverage}% < 100%")
        if completeness.get("execution_successful") is False:
            result.completeness = Completeness.FAILED
            completeness_detail_parts.append("analysis_completeness.execution_successful=false")
        partial = completeness.get("partially_inspected_files")
        uninspected = completeness.get("entirely_uninspected_files")
        if partial or uninspected:
            completeness_detail_parts.append(
                f"部分检查 {partial or 0} 个文件，未检查 {uninspected or 0} 个文件"
            )
        ledger = completeness.get("ledger_exceptions")
        if isinstance(ledger, list) and ledger:
            fatal = [x for x in ledger if isinstance(x, dict) and x.get("fatal")]
            completeness_detail_parts.append(f"ledger 例外 {len(ledger)} 条")
            if fatal:
                result.completeness = Completeness.PARTIAL
                completeness_detail_parts.append(f"其中致命例外 {len(fatal)} 条")

    findings: list[Finding] = []
    for item in data["issues"]:
        if not isinstance(item, dict):
            result.engine_warnings.append("NVIDIA issues 中存在非对象条目，已跳过并降低完整性")
            result.completeness = Completeness.PARTIAL
            continue
        severity = severity_from(item.get("severity"))
        if severity is None or severity == "UNKNOWN":
            result.engine_warnings.append(
                f"NVIDIA 规则 {item.get('id', '?')} 返回未知严重度 {item.get('severity')!r}"
            )
            severity = "UNKNOWN"
            result.completeness = Completeness.PARTIAL
        location = item.get("location") if isinstance(item.get("location"), dict) else {}
        confidence = item.get("confidence")
        findings.append(
            _finding(
                engine="nvidia",
                rule_id=str(item.get("id") or item.get("rule_id") or ""),
                category=str(item.get("category") or "unknown"),
                severity=severity,
                title=str(item.get("pattern") or item.get("category") or item.get("id") or ""),
                description=str(item.get("explanation") or ""),
                file=str(location.get("file") or ""),
                line=location.get("start_line"),
                snippet=str(item.get("finding") or item.get("code_snippet") or ""),
                remediation=str(item.get("remediation") or ""),
                confidence=float(confidence) if isinstance(confidence, (int, float)) else None,
                evidence_ref=evidence_path,
                metadata={
                    "engine_finding_id": item.get("finding_id"),
                    "engine_rule_id": item.get("id"),
                    "surface": item.get("surface"),
                    "tags": item.get("tags") if isinstance(item.get("tags"), list) else [],
                    "match_fingerprint": item.get("match_fingerprint"),
                    "occurrences": item.get("occurrences") if isinstance(item.get("occurrences"), list) else [],
                },
            )
        )
    result.findings = findings

    for item in data.get("suppressed") or []:
        if not isinstance(item, dict):
            continue
        location = item.get("location") if isinstance(item.get("location"), dict) else {}
        result.suppressed.append(
            _finding(
                engine="nvidia",
                rule_id=str(item.get("id") or item.get("rule_id") or ""),
                category=str(item.get("category") or "unknown"),
                severity=severity_from(item.get("severity")) or "UNKNOWN",
                title=str(item.get("pattern") or item.get("category") or ""),
                file=str(location.get("file") or ""),
                line=location.get("start_line"),
                snippet=str(item.get("finding") or ""),
                evidence_ref=evidence_path,
                metadata={"suppressed": True},
            )
        )
    suppressed_count = data.get("suppressed_count")
    if isinstance(suppressed_count, int) and suppressed_count != len(data.get("suppressed") or []):
        result.engine_warnings.append(
            f"suppressed_count={suppressed_count} 与 suppressed 数组长度 "
            f"{len(data.get('suppressed') or [])} 不一致"
        )

    if result.completeness is Completeness.NOT_RUN:
        result.completeness = Completeness.COMPLETE
    result.completeness_detail = "；".join(completeness_detail_parts)

    if exit_code == 1:
        # With the default command, NVIDIA uses exit 1 for risk_score > 50.
        # That is a completed scan with a high-risk result, not a crash.
        result.status = TaskStatus.OK if result.completeness is not Completeness.FAILED else TaskStatus.PARTIAL
        result.engine_warnings.append(
            "NVIDIA 退出码 1，报告可解析且 execution_successful=true；按完成但高风险处理"
        )
    else:
        result.status = TaskStatus.OK if result.completeness is not Completeness.FAILED else TaskStatus.PARTIAL

    result.finding_max_severity = max_severity(f.severity for f in findings)
    metadata = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    result.raw_meta = {
        "skillspector_version": metadata.get("skillspector_version"),
        "llm_requested": metadata.get("llm_requested"),
        "llm_available": metadata.get("llm_available"),
        "meta_analysis_applied": metadata.get("meta_analysis_applied"),
        "filtering_mode": metadata.get("filtering_mode"),
        "analysis_status": (completeness or {}).get("status") if isinstance(completeness, dict) else None,
        "coverage_percent": (completeness or {}).get("coverage_percent") if isinstance(completeness, dict) else None,
        "timestamp": (data.get("skill") or {}).get("scanned_at") if isinstance(data.get("skill"), dict) else None,
        "stderr": clean_text(stderr, 500),
    }
    return result
