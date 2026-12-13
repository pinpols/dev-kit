"""Normalized audit model shared by parsers, storage, reports and CLI.

Design rules:
* task status, completeness, risk level and human review are independent axes;
* INFO is advisory, never a risk count;
* an engine summary never silently overrides per-finding evidence;
* "malicious" is never inferred automatically.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

SCHEMA_VERSION = "1.0"

SEVERITY_ORDER = {
    "NONE": 0,
    "INFO": 1,
    "LOW": 2,
    "MEDIUM": 3,
    "HIGH": 4,
    "CRITICAL": 5,
    "UNKNOWN": 6,
}

RISK_ORDER = {
    "NONE": 0,
    "INFO": 1,
    "LOW": 2,
    "MEDIUM": 3,
    "HIGH": 4,
    "CRITICAL": 5,
    "UNKNOWN": 6,
}


class TaskStatus(StrEnum):
    OK = "OK"
    PARTIAL = "PARTIAL"
    TIMEOUT = "TIMEOUT"
    EXIT_ERROR = "EXIT_ERROR"
    CONFIG_ERROR = "CONFIG_ERROR"
    PARSE_ERROR = "PARSE_ERROR"
    SCHEMA_MISMATCH = "SCHEMA_MISMATCH"
    MISSING_ENGINE = "MISSING_ENGINE"
    SKIPPED = "SKIPPED"
    INTERRUPTED = "INTERRUPTED"

    @property
    def failed(self) -> bool:
        return self in {
            TaskStatus.TIMEOUT,
            TaskStatus.EXIT_ERROR,
            TaskStatus.CONFIG_ERROR,
            TaskStatus.PARSE_ERROR,
            TaskStatus.SCHEMA_MISMATCH,
            TaskStatus.MISSING_ENGINE,
            TaskStatus.SKIPPED,
            TaskStatus.INTERRUPTED,
        }


class Completeness(StrEnum):
    COMPLETE = "COMPLETE"
    PARTIAL = "PARTIAL"
    FAILED = "FAILED"
    NOT_RUN = "NOT_RUN"

    @property
    def rank(self) -> int:
        return {
            Completeness.COMPLETE: 0,
            Completeness.PARTIAL: 1,
            Completeness.FAILED: 2,
            Completeness.NOT_RUN: 3,
        }[self]


class RiskLevel(StrEnum):
    NONE = "NONE"
    INFO = "INFO"
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"
    CRITICAL = "CRITICAL"
    UNKNOWN = "UNKNOWN"

    @property
    def rank(self) -> int:
        return RISK_ORDER[self.value]


class ReviewStatus(StrEnum):
    UNREVIEWED = "UNREVIEWED"
    ACKNOWLEDGED = "ACKNOWLEDGED"
    CONFIRMED_RISK = "CONFIRMED_RISK"
    FALSE_POSITIVE = "FALSE_POSITIVE"
    ACCEPTED_RISK = "ACCEPTED_RISK"
    MITIGATED = "MITIGATED"

    @property
    def human_set(self) -> bool:
        return self is not ReviewStatus.UNREVIEWED


class Verdict(StrEnum):
    NO_RISK_REPORTED = "NO_RISK_REPORTED"
    ADVISORY_ONLY = "ADVISORY_ONLY"
    RISK_REPORTED = "RISK_REPORTED"
    REVIEW_REQUIRED = "REVIEW_REQUIRED"
    AUDIT_INCOMPLETE = "AUDIT_INCOMPLETE"


class SourceStatus(StrEnum):
    VERIFIED_LOCAL = "VERIFIED_LOCAL"
    ADVISORY = "ADVISORY"
    SUSPICIOUS = "SUSPICIOUS"
    BROKEN = "BROKEN"
    UNKNOWN = "UNKNOWN"


class Disposition(StrEnum):
    RISK = "RISK"
    ADVISORY = "ADVISORY"
    UNKNOWN = "UNKNOWN"


def severity_from(value: Any) -> str | None:
    """Normalize an engine severity token; unknown values stay unknown."""
    if not isinstance(value, str):
        return None
    token = value.strip().upper()
    if token in {"NONE", "SAFE", "CLEAN", "PASS", "OK"}:
        return "NONE"
    if token in {"INFO", "INFORMATIONAL", "NOTE", "NOTICE"}:
        return "INFO"
    if token in {"MODERATE"}:
        return "MEDIUM"
    if token in {"SEVERE"}:
        return "HIGH"
    if token in {"CRIT", "BLOCKER"}:
        return "CRITICAL"
    if token in SEVERITY_ORDER:
        return token
    return "UNKNOWN"


def max_severity(values: Iterable[str]) -> str:
    best = "NONE"
    for value in values:
        normalized = severity_from(value) or "UNKNOWN"
        if SEVERITY_ORDER[normalized] > SEVERITY_ORDER[best]:
            best = normalized
    return best


def finding_fingerprint(
    *,
    engine: str,
    rule_id: str,
    file: str,
    line: int | None,
    match: str,
    content_hash: str | None,
) -> str:
    """Stable per-finding identity.

    Deliberately excludes skill name, report order and severity (severity can
    be re-scored by an analyzer without becoming a different finding).  The
    content hash ties the review to exact bytes and prevents cross-version
    false-positive inheritance.
    """
    normalized_match = " ".join((match or "").split())[:2000]
    payload = {
        "engine": engine,
        "rule_id": rule_id,
        "file": file.replace("\\", "/"),
        "line": line,
        "match": normalized_match,
        "content_hash": content_hash or "",
    }
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()


@dataclass
class Finding:
    engine: str
    rule_id: str
    category: str
    severity: str
    title: str
    description: str = ""
    file: str = ""
    line: int | None = None
    snippet: str = ""
    remediation: str = ""
    confidence: float | None = None
    analyzer: str = ""
    fingerprint: str = ""
    content_hash: str | None = None
    evidence_ref: str = ""
    review_status: ReviewStatus = ReviewStatus.UNREVIEWED
    metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def normalized_severity(self) -> str:
        return severity_from(self.severity) or "UNKNOWN"

    @property
    def is_advisory(self) -> bool:
        return self.normalized_severity == "INFO"

    @property
    def disposition(self) -> Disposition:
        if self.normalized_severity == "UNKNOWN":
            return Disposition.UNKNOWN
        if self.is_advisory:
            return Disposition.ADVISORY
        return Disposition.RISK

    @property
    def effective(self) -> bool:
        """Whether this finding still counts toward the review queue.

        A human FALSE_POSITIVE keeps the raw finding and evidence but removes
        it from effective risk.  It never disappears from the CSV.
        """
        return self.review_status is not ReviewStatus.FALSE_POSITIVE

    def ensure_fingerprint(self, content_hash: str | None) -> None:
        if not self.fingerprint:
            self.content_hash = content_hash
            self.fingerprint = finding_fingerprint(
                engine=self.engine,
                rule_id=self.rule_id,
                file=self.file,
                line=self.line,
                match=self.snippet or self.title,
                content_hash=content_hash,
            )

    def to_dict(self) -> dict[str, Any]:
        return {
            "engine": self.engine,
            "rule_id": self.rule_id,
            "category": self.category,
            "severity": self.normalized_severity,
            "disposition": self.disposition.value,
            "title": self.title,
            "description": self.description,
            "file": self.file,
            "line": self.line,
            "snippet": self.snippet,
            "remediation": self.remediation,
            "confidence": self.confidence,
            "analyzer": self.analyzer,
            "fingerprint": self.fingerprint,
            "content_hash": self.content_hash,
            "evidence_ref": self.evidence_ref,
            "review_status": self.review_status.value,
            "metadata": self.metadata,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Finding:
        return cls(
            engine=str(data.get("engine", "")),
            rule_id=str(data.get("rule_id", "")),
            category=str(data.get("category", "")),
            severity=str(data.get("severity", "UNKNOWN")),
            title=str(data.get("title", "")),
            description=str(data.get("description", "")),
            file=str(data.get("file", "")),
            line=data.get("line"),
            snippet=str(data.get("snippet", "")),
            remediation=str(data.get("remediation", "")),
            confidence=data.get("confidence"),
            analyzer=str(data.get("analyzer", "")),
            fingerprint=str(data.get("fingerprint", "")),
            content_hash=data.get("content_hash"),
            evidence_ref=str(data.get("evidence_ref", "")),
            review_status=ReviewStatus(data.get("review_status", "UNREVIEWED")),
            metadata=dict(data.get("metadata") or {}),
        )


@dataclass
class EngineResult:
    engine: str
    display_name: str
    engine_version: str = "UNKNOWN"
    rules_fingerprint: str = "UNKNOWN"
    status: TaskStatus = TaskStatus.SKIPPED
    exit_code: int | None = None
    elapsed_ms: int = 0
    cache_hit: bool = False
    findings: list[Finding] = field(default_factory=list)
    suppressed: list[Finding] = field(default_factory=list)
    completeness: Completeness = Completeness.NOT_RUN
    completeness_detail: str = ""
    engine_safe_flag: bool | None = None
    engine_summary_severity: str = "NONE"
    finding_max_severity: str = "NONE"
    risk_score: int | None = None
    recommendation: str | None = None
    issue_max_severity: str = "NONE"
    engine_warnings: list[str] = field(default_factory=list)
    error: str = ""
    evidence_path: str = ""
    evidence_sha256: str = ""
    command: list[str] = field(default_factory=list)
    scan_depth: dict[str, Any] = field(default_factory=dict)
    raw_meta: dict[str, Any] = field(default_factory=dict)

    @property
    def risk_findings(self) -> list[Finding]:
        return [f for f in self.findings if f.disposition is Disposition.RISK and f.effective]

    @property
    def advisory_findings(self) -> list[Finding]:
        return [f for f in self.findings if f.disposition is Disposition.ADVISORY and f.effective]

    @property
    def unknown_findings(self) -> list[Finding]:
        return [f for f in self.findings if f.disposition is Disposition.UNKNOWN and f.effective]

    @property
    def risk_level(self) -> RiskLevel:
        """Engine-level risk.

        Cisco has no score; use its non-advisory finding maximum.  NVIDIA has a
        score band; use the engine band, but never below the engine's own
        non-advisory finding maximum for CRITICAL findings.  Both values are
        still reported separately in details.
        """
        candidates: list[str] = []
        if self.status.failed or self.completeness is Completeness.FAILED:
            # A failed, timed-out or missing engine has no risk conclusion.
            # NONE would read as "clean" and is forbidden by the design.
            return RiskLevel.UNKNOWN
        if any(
            f.disposition is Disposition.UNKNOWN and f.effective
            for f in self.findings
        ):
            return RiskLevel.UNKNOWN
        if self.engine_summary_severity not in {"", "NONE", "UNKNOWN"}:
            candidates.append(self.engine_summary_severity)
        if self.engine == "cisco":
            if not self.risk_findings:
                return RiskLevel.NONE
            candidates.extend(f.normalized_severity for f in self.risk_findings)
        else:
            if not self.risk_findings:
                # NVIDIA emits a LOW band for a clean report; a zero score with
                # no issues is not a risk.  Suppressed-only reports also expose
                # no active findings and must not inherit the suppressed score.
                score = self.risk_score or 0
                return RiskLevel.NONE if score <= 0 else RiskLevel(severity_from(
                    self.engine_summary_severity) or "NONE")
            # NVIDIA scoring intentionally allows a HIGH issue in a LOW band.
            # Keep the band as the headline risk, but a CRITICAL finding is a
            # closed proof and cannot be downgraded below CRITICAL.
            if any(f.normalized_severity == "CRITICAL" for f in self.risk_findings):
                candidates.append("CRITICAL")
        top = max_severity(candidates) if candidates else "NONE"
        try:
            return RiskLevel(top)
        except ValueError:
            return RiskLevel.UNKNOWN

    @property
    def has_unreviewed_risk(self) -> bool:
        return any(
            f.effective and f.review_status is ReviewStatus.UNREVIEWED
            for f in self.risk_findings
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "engine": self.engine,
            "display_name": self.display_name,
            "engine_version": self.engine_version,
            "rules_fingerprint": self.rules_fingerprint,
            "status": self.status.value,
            "exit_code": self.exit_code,
            "elapsed_ms": self.elapsed_ms,
            "cache_hit": self.cache_hit,
            "findings": [f.to_dict() for f in self.findings],
            "suppressed": [f.to_dict() for f in self.suppressed],
            "completeness": self.completeness.value,
            "completeness_detail": self.completeness_detail,
            "engine_safe_flag": self.engine_safe_flag,
            "engine_summary_severity": self.engine_summary_severity,
            "finding_max_severity": self.finding_max_severity,
            "risk_score": self.risk_score,
            "recommendation": self.recommendation,
            "issue_max_severity": self.issue_max_severity,
            "engine_warnings": self.engine_warnings,
            "error": self.error,
            "evidence_path": self.evidence_path,
            "evidence_sha256": self.evidence_sha256,
            "command": self.command,
            "scan_depth": self.scan_depth,
            "raw_meta": self.raw_meta,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> EngineResult:
        return cls(
            engine=str(data.get("engine", "")),
            display_name=str(data.get("display_name", "")),
            engine_version=str(data.get("engine_version", "UNKNOWN")),
            rules_fingerprint=str(data.get("rules_fingerprint", "UNKNOWN")),
            status=TaskStatus(data.get("status", "SKIPPED")),
            exit_code=data.get("exit_code"),
            elapsed_ms=int(data.get("elapsed_ms") or 0),
            cache_hit=bool(data.get("cache_hit")),
            findings=[Finding.from_dict(item) for item in data.get("findings") or []],
            suppressed=[Finding.from_dict(item) for item in data.get("suppressed") or []],
            completeness=Completeness(data.get("completeness", "NOT_RUN")),
            completeness_detail=str(data.get("completeness_detail", "")),
            engine_safe_flag=data.get("engine_safe_flag"),
            engine_summary_severity=str(data.get("engine_summary_severity", "NONE")),
            finding_max_severity=str(data.get("finding_max_severity", "NONE")),
            risk_score=data.get("risk_score"),
            recommendation=data.get("recommendation"),
            issue_max_severity=str(data.get("issue_max_severity", "NONE")),
            engine_warnings=list(data.get("engine_warnings") or []),
            error=str(data.get("error", "")),
            evidence_path=str(data.get("evidence_path", "")),
            evidence_sha256=str(data.get("evidence_sha256", "")),
            command=list(data.get("command") or []),
            scan_depth=dict(data.get("scan_depth") or {}),
            raw_meta=dict(data.get("raw_meta") or {}),
        )


@dataclass
class SourceAssessment:
    status: SourceStatus = SourceStatus.UNKNOWN
    reasons: list[str] = field(default_factory=list)
    advisories: list[str] = field(default_factory=list)
    owner_ok: bool | None = None
    writable_by_others: bool = False
    special_files: int = 0
    symlinks: int = 0
    executable_files: int = 0
    hidden_files: int = 0
    file_count: int = 0
    total_bytes: int = 0
    declared_name: str = ""
    declared_version: str = ""
    declared_license: str = ""
    external_urls: int = 0
    allowed_tools: str = ""
    large_asset: bool = False
    git_head: str = ""
    git_remote: bool = False
    signature: str = "UNSIGNED_UNVERIFIED"

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status.value,
            "reasons": self.reasons,
            "advisories": self.advisories,
            "owner_ok": self.owner_ok,
            "writable_by_others": self.writable_by_others,
            "special_files": self.special_files,
            "symlinks": self.symlinks,
            "executable_files": self.executable_files,
            "hidden_files": self.hidden_files,
            "file_count": self.file_count,
            "total_bytes": self.total_bytes,
            "declared_name": self.declared_name,
            "declared_version": self.declared_version,
            "declared_license": self.declared_license,
            "external_urls": self.external_urls,
            "allowed_tools": self.allowed_tools,
            "large_asset": self.large_asset,
            "git_head": self.git_head,
            "git_remote": self.git_remote,
            "signature": self.signature,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> SourceAssessment:
        return cls(
            status=SourceStatus(data.get("status", "UNKNOWN")),
            reasons=list(data.get("reasons") or []),
            advisories=list(data.get("advisories") or []),
            owner_ok=data.get("owner_ok"),
            writable_by_others=bool(data.get("writable_by_others")),
            special_files=int(data.get("special_files") or 0),
            symlinks=int(data.get("symlinks") or 0),
            executable_files=int(data.get("executable_files") or 0),
            hidden_files=int(data.get("hidden_files") or 0),
            file_count=int(data.get("file_count") or 0),
            total_bytes=int(data.get("total_bytes") or 0),
            declared_name=str(data.get("declared_name", "")),
            declared_version=str(data.get("declared_version", "")),
            declared_license=str(data.get("declared_license", "")),
            external_urls=int(data.get("external_urls") or 0),
            allowed_tools=str(data.get("allowed_tools", "")),
            large_asset=bool(data.get("large_asset")),
            git_head=str(data.get("git_head", "")),
            git_remote=bool(data.get("git_remote")),
            signature=str(data.get("signature", "UNSIGNED_UNVERIFIED")),
        )


@dataclass
class ImpactAssessment:
    impacted_agents: list[str] = field(default_factory=list)
    aliases: list[str] = field(default_factory=list)
    categories: list[str] = field(default_factory=list)
    shared: bool = False
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "impacted_agents": self.impacted_agents,
            "aliases": self.aliases,
            "categories": self.categories,
            "shared": self.shared,
            "notes": self.notes,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> ImpactAssessment:
        return cls(
            impacted_agents=list(data.get("impacted_agents") or []),
            aliases=list(data.get("aliases") or []),
            categories=list(data.get("categories") or []),
            shared=bool(data.get("shared")),
            notes=list(data.get("notes") or []),
        )


@dataclass
class SkillAudit:
    asset_id: str
    name: str
    path: str
    content_hash: str | None
    agents: list[str]
    aliases: list[str]
    categories: list[str]
    source: SourceAssessment
    impact: ImpactAssessment
    copies: list[str] = field(default_factory=list)
    engines: dict[str, EngineResult] = field(default_factory=dict)
    incomplete_reasons: list[str] = field(default_factory=list)

    @property
    def findings(self) -> list[Finding]:
        return [f for engine in self.engines.values() for f in engine.findings]

    @property
    def risk_findings(self) -> list[Finding]:
        return [f for engine in self.engines.values() for f in engine.risk_findings]

    @property
    def advisories(self) -> list[Finding]:
        return [f for engine in self.engines.values() for f in engine.advisory_findings]

    @property
    def advisory_count(self) -> int:
        return len(self.advisories)

    @property
    def risk_level(self) -> RiskLevel:
        levels = [engine.risk_level for engine in self.engines.values()]
        if not levels:
            return RiskLevel.UNKNOWN
        top = max(levels, key=lambda item: item.rank)
        # INFO in an engine summary is not a risk; it belongs to advisories.
        return RiskLevel.NONE if top is RiskLevel.INFO else top

    @property
    def finding_max_severity(self) -> str:
        return max_severity(
            f.normalized_severity
            for f in self.risk_findings
            if f.normalized_severity not in {"UNKNOWN"}
        )

    @property
    def completeness(self) -> Completeness:
        if not self.engines:
            return Completeness.NOT_RUN
        ranks = [engine.completeness for engine in self.engines.values()]
        if any(rank is Completeness.FAILED for rank in ranks):
            return Completeness.FAILED if all(
                rank in {Completeness.FAILED, Completeness.NOT_RUN} for rank in ranks
            ) else Completeness.PARTIAL
        if any(rank is Completeness.PARTIAL for rank in ranks):
            return Completeness.PARTIAL
        if any(rank is Completeness.NOT_RUN for rank in ranks):
            return Completeness.PARTIAL
        return Completeness.COMPLETE

    @property
    def divergent(self) -> bool:
        """True when engines disagree materially about the same content."""
        engines = list(self.engines.values())
        if len(engines) < 2:
            return False
        complete = [e for e in engines if not e.status.failed]
        if len(complete) < 2:
            return False
        levels = {e.engine: e.risk_level for e in complete}
        values = list(levels.values())
        if RiskLevel.UNKNOWN in values:
            return False
        high = [v for v in values if v.rank >= RiskLevel.HIGH.rank]
        low = [v for v in values if v.rank <= RiskLevel.LOW.rank]
        return bool(high and low)

    @property
    def review_required(self) -> bool:
        # No engine ran: this is an inventory record, not an audit result.
        # It must not fabricate a review queue (shared aliases included).
        if not self.engines:
            return False
        if self.source.status is SourceStatus.SUSPICIOUS:
            return True
        if any(e.status.failed for e in self.engines.values()):
            return True
        # Partial coverage, skipped analyzers and unknown severities cannot be
        # used as a pass.  They are not "failed", but a human must look.
        if self.completeness in {Completeness.PARTIAL, Completeness.FAILED}:
            return True
        if any(
            f.disposition is Disposition.UNKNOWN and f.effective
            for f in self.findings
        ):
            return True
        if self.divergent:
            return True
        # UNKNOWN is not a high risk level; failed/missing engines and unknown
        # severities are handled above.  Treating UNKNOWN as HIGH made the
        # inventory-only pass look like an 86-item review queue.
        if RiskLevel.HIGH.rank <= self.risk_level.rank < RiskLevel.UNKNOWN.rank:
            return True
        # A single HIGH/CRITICAL finding requires a human look even when the
        # engine's aggregate band is lower (NVIDIA scoring is contextual).
        if any(
            f.normalized_severity in {"HIGH", "CRITICAL"} and f.effective
            for f in self.risk_findings
        ):
            return True
        # Cross-agent impact does not change the risk level; it raises the
        # review priority once there is meaningful (MEDIUM+) risk.
        return bool(
            self.impact.shared
            and self.risk_level
            in {RiskLevel.MEDIUM, RiskLevel.HIGH, RiskLevel.CRITICAL}
        )

    @property
    def unreviewed_count(self) -> int:
        # INFO advisories are never a review/risk queue item.  Unknown-severity
        # findings and real risk findings both require a human decision.
        return sum(
            1
            for f in self.findings
            if f.effective
            and f.review_status is ReviewStatus.UNREVIEWED
            and f.disposition is not Disposition.ADVISORY
        )

    @property
    def verdict(self) -> Verdict:
        if self.completeness in {Completeness.FAILED, Completeness.NOT_RUN}:
            return Verdict.AUDIT_INCOMPLETE
        if self.review_required:
            return Verdict.REVIEW_REQUIRED
        if self.risk_level.rank > RiskLevel.NONE.rank:
            return Verdict.RISK_REPORTED
        if self.advisory_count:
            return Verdict.ADVISORY_ONLY
        return Verdict.NO_RISK_REPORTED

    def to_dict(self) -> dict[str, Any]:
        return {
            "asset_id": self.asset_id,
            "name": self.name,
            "path": self.path,
            "content_hash": self.content_hash,
            "agents": self.agents,
            "aliases": self.aliases,
            "categories": self.categories,
            "copies": self.copies,
            "source": self.source.to_dict(),
            "impact": self.impact.to_dict(),
            "engines": {key: value.to_dict() for key, value in self.engines.items()},
            "risk_level": self.risk_level.value,
            "finding_max_severity": self.finding_max_severity,
            "advisory_count": self.advisory_count,
            "completeness": self.completeness.value,
            "divergent": self.divergent,
            "review_required": self.review_required,
            "unreviewed_count": self.unreviewed_count,
            "verdict": self.verdict.value,
            "incomplete_reasons": self.incomplete_reasons,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> SkillAudit:
        return cls(
            asset_id=str(data.get("asset_id", "")),
            name=str(data.get("name", "")),
            path=str(data.get("path", "")),
            content_hash=data.get("content_hash"),
            agents=list(data.get("agents") or []),
            aliases=list(data.get("aliases") or []),
            categories=list(data.get("categories") or []),
            source=SourceAssessment.from_dict(data.get("source") or {}),
            impact=ImpactAssessment.from_dict(data.get("impact") or {}),
            copies=list(data.get("copies") or []),
            engines={
                key: EngineResult.from_dict(value)
                for key, value in (data.get("engines") or {}).items()
            },
            incomplete_reasons=list(data.get("incomplete_reasons") or []),
        )


@dataclass
class AuditRun:
    run_id: str
    started_at: str
    finished_at: str | None
    scope: str
    skills: list[SkillAudit]
    engine_versions: dict[str, str]
    rules_fingerprints: dict[str, str]
    cache_enabled: bool
    cache_hits: int = 0
    interrupted: bool = False
    inventory_only: bool = False
    report_path: str = ""
    evidence_paths: list[str] = field(default_factory=list)
    options: dict[str, Any] = field(default_factory=dict)
    coverage: list[dict[str, Any]] = field(default_factory=list)
    engine_probes: dict[str, Any] = field(default_factory=dict)
    isolation_records: list[dict[str, Any]] = field(default_factory=list)

    @property
    def risk_counts(self) -> dict[str, int]:
        counts = {level.value: 0 for level in RiskLevel}
        for skill in self.skills:
            counts[skill.risk_level.value] += 1
        return counts

    @property
    def advisory_count(self) -> int:
        return sum(skill.advisory_count for skill in self.skills)

    @property
    def review_count(self) -> int:
        return sum(1 for skill in self.skills if skill.review_required)

    @property
    def unreviewed_findings(self) -> int:
        return sum(skill.unreviewed_count for skill in self.skills)

    @property
    def complete_count(self) -> int:
        return sum(1 for s in self.skills if s.completeness is Completeness.COMPLETE)

    @property
    def partial_count(self) -> int:
        return sum(1 for s in self.skills if s.completeness is Completeness.PARTIAL)

    @property
    def failed_count(self) -> int:
        if self.inventory_only:
            return 0
        return sum(1 for s in self.skills if s.completeness in {Completeness.FAILED, Completeness.NOT_RUN})

    @property
    def divergent_count(self) -> int:
        return sum(1 for s in self.skills if s.divergent)

    @property
    def exit_code(self) -> int:
        if self.interrupted:
            return 130
        if self.inventory_only:
            return 0
        if self.failed_count or self.partial_count:
            return 3
        if any(s.risk_level.rank > RiskLevel.NONE.rank for s in self.skills):
            return 1
        return 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "run_id": self.run_id,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "scope": self.scope,
            "engine_versions": self.engine_versions,
            "rules_fingerprints": self.rules_fingerprints,
            "cache_enabled": self.cache_enabled,
            "cache_hits": self.cache_hits,
            "interrupted": self.interrupted,
            "inventory_only": self.inventory_only,
            "report_path": self.report_path,
            "options": self.options,
            "coverage": self.coverage,
            "engine_probes": self.engine_probes,
            "isolation_records": self.isolation_records,
            "summary": {
                "skills": len(self.skills),
                "risk_counts": self.risk_counts,
                "advisory_count": self.advisory_count,
                "review_count": self.review_count,
                "unreviewed_findings": self.unreviewed_findings,
                "complete_count": self.complete_count,
                "partial_count": self.partial_count,
                "failed_count": self.failed_count,
                "divergent_count": self.divergent_count,
            },
            "skills": [skill.to_dict() for skill in self.skills],
        }
