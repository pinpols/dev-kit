"""Human review state and precise false-positive handling."""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from devkit.core.db import Database
from devkit.modules.skills.models import (
    Disposition,
    EngineResult,
    ReviewStatus,
    SkillAudit,
)


def _utcnow() -> datetime:
    return datetime.now(UTC)


@dataclass
class ReviewRecord:
    review_id: str
    asset_id: str
    content_hash: str
    engine: str
    rule_id: str
    finding_fingerprint: str
    status: ReviewStatus
    reviewer: str
    note: str
    engine_version: str
    rules_fingerprint: str
    created_at: str
    expires_at: str | None = None
    stale_reason: str = ""

    def applies_to(self, finding, engine_result: EngineResult, content_hash: str | None) -> bool:
        if self.finding_fingerprint != finding.fingerprint:
            return False
        if not content_hash or self.content_hash != content_hash:
            self.stale_reason = "content hash changed"
            return False
        if self.engine_version != engine_result.engine_version:
            self.stale_reason = "engine version changed"
            return False
        if self.rules_fingerprint != engine_result.rules_fingerprint:
            self.stale_reason = "rules fingerprint changed"
            return False
        if self.expires_at:
            try:
                if datetime.fromisoformat(self.expires_at) <= _utcnow():
                    self.stale_reason = "review expired"
                    return False
            except ValueError:
                self.stale_reason = "invalid review expiry"
                return False
        return True


class ReviewStore:
    def __init__(self, db: Database | None) -> None:
        self.db = db
        self.stale_reasons: list[str] = []

    @property
    def enabled(self) -> bool:
        return self.db is not None

    def load(self) -> dict[str, ReviewRecord]:
        if not self.enabled:
            return {}
        records: dict[str, ReviewRecord] = {}
        try:
            # Ascending order means the newest record for a fingerprint wins
            # when we assign into the dict below.
            rows = self.db.execute(
                "SELECT * FROM skill_reviews ORDER BY created_at ASC"
            ).fetchall()
        except Exception:
            return {}
        for row in rows:
            try:
                status = ReviewStatus(row["status"])
            except ValueError:
                continue
            record = ReviewRecord(
                review_id=row["review_id"],
                asset_id=row["asset_id"],
                content_hash=row["content_hash"],
                engine=row["engine"],
                rule_id=row["rule_id"],
                finding_fingerprint=row["finding_fingerprint"],
                status=status,
                reviewer=row["reviewer"],
                note=row["note"],
                engine_version=row["engine_version"],
                rules_fingerprint=row["rules_fingerprint"],
                created_at=row["created_at"],
                expires_at=row["expires_at"],
            )
            records[record.finding_fingerprint] = record
        return records

    def apply(self, skill: SkillAudit, records: dict[str, ReviewRecord] | None = None) -> None:
        records = records if records is not None else self.load()
        if not records:
            return
        for engine_name, engine in skill.engines.items():
            for finding in engine.findings:
                record = records.get(finding.fingerprint)
                if record is None:
                    continue
                if record.applies_to(finding, engine, skill.content_hash):
                    finding.review_status = record.status
                elif record.stale_reason:
                    finding.metadata["review_stale_reason"] = record.stale_reason
                    self.stale_reasons.append(
                        f"{skill.name}/{engine_name}/{finding.rule_id}: {record.stale_reason}"
                    )

    def set_review(
        self,
        *,
        finding_fingerprint: str,
        status: ReviewStatus | str,
        note: str,
        reviewer: str,
        asset_id: str,
        content_hash: str,
        engine: str,
        rule_id: str,
        engine_version: str,
        rules_fingerprint: str,
        expires_days: int | None = None,
    ) -> ReviewRecord:
        if not self.enabled:
            raise RuntimeError("review storage is unavailable")
        try:
            status_enum = ReviewStatus(status)
        except ValueError as exc:
            raise ValueError(f"unknown review status: {status}") from exc
        if status_enum is ReviewStatus.UNREVIEWED:
            raise ValueError("use a concrete review status, not UNREVIEWED")
        note = " ".join((note or "").split())
        if not note:
            raise ValueError("a review note is required")
        if not finding_fingerprint:
            raise ValueError("finding fingerprint is required")
        now = _utcnow()
        review_id = "rev-" + uuid.uuid4().hex[:16]
        expires = (
            now + timedelta(days=expires_days) if expires_days is not None else None
        )
        record = ReviewRecord(
            review_id=review_id,
            asset_id=asset_id,
            content_hash=content_hash,
            engine=engine,
            rule_id=rule_id,
            finding_fingerprint=finding_fingerprint,
            status=status_enum,
            reviewer=reviewer,
            note=note,
            engine_version=engine_version,
            rules_fingerprint=rules_fingerprint,
            created_at=now.isoformat(),
            expires_at=expires.isoformat() if expires else None,
        )
        try:
            with self.db.transaction() as conn:
                conn.execute(
                    "INSERT INTO skill_reviews("
                    "review_id, asset_id, content_hash, engine, rule_id, finding_fingerprint,"
                    "status, reviewer, note, engine_version, rules_fingerprint, created_at, expires_at)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        record.review_id,
                        record.asset_id,
                        record.content_hash,
                        record.engine,
                        record.rule_id,
                        record.finding_fingerprint,
                        record.status.value,
                        record.reviewer,
                        record.note,
                        record.engine_version,
                        record.rules_fingerprint,
                        record.created_at,
                        record.expires_at,
                    ),
                )
                conn.execute(
                    "INSERT INTO review_events(review_id, action, payload_json, created_at)"
                    " VALUES(?,?,?,?)",
                    (
                        review_id,
                        "set",
                        json.dumps(
                            {
                                "status": record.status.value,
                                "reviewer": reviewer,
                                "note": note,
                                "asset_id": asset_id,
                                "engine": engine,
                                "rule_id": rule_id,
                                "fingerprint": finding_fingerprint,
                            },
                            ensure_ascii=False,
                        ),
                        record.created_at,
                    ),
                )
        except Exception as exc:
            raise RuntimeError(f"review could not be saved: {exc}") from exc
        return record

    def list(self) -> list[ReviewRecord]:
        return sorted(self.load().values(), key=lambda item: item.created_at, reverse=True)


def find_finding(db: Database | None, fingerprint: str) -> dict[str, Any] | None:
    """Latest stored raw finding for a fingerprint, across runs."""
    if db is None or not fingerprint:
        return None
    try:
        row = db.execute(
            "SELECT * FROM skill_findings WHERE finding_fingerprint = ?"
            " ORDER BY created_at DESC LIMIT 1",
            (fingerprint,),
        ).fetchone()
    except Exception:
        return None
    return dict(row) if row is not None else None


def latest_reviews(db: Database | None) -> list[dict[str, Any]]:
    if db is None:
        return []
    try:
        rows = db.execute(
            "SELECT r.*, f.title AS finding_title, f.severity AS finding_severity,"
            " f.file AS finding_file, f.line AS finding_line"
            " FROM skill_reviews r"
            " LEFT JOIN skill_findings f ON f.finding_fingerprint = r.finding_fingerprint"
            " ORDER BY r.created_at DESC"
        ).fetchall()
    except Exception:
        return []
    return [dict(row) for row in rows]


def review_summary(skill: SkillAudit) -> dict[str, Any]:
    counts = {status.value: 0 for status in ReviewStatus}
    for finding in skill.findings:
        counts[finding.review_status.value] += 1
    return {
        "counts": counts,
        "unreviewed_risk_findings": sum(
            1
            for f in skill.findings
            if f.disposition is Disposition.RISK
            and f.review_status is ReviewStatus.UNREVIEWED
        ),
        "false_positive_risk_findings": sum(
            1
            for f in skill.findings
            if f.disposition is Disposition.RISK
            and f.review_status is ReviewStatus.FALSE_POSITIVE
        ),
    }
