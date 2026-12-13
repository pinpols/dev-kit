"""SQLite-backed scan cache with explicit invalidation."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from devkit import __version__
from devkit.core.db import Database
from devkit.modules.skills.models import (
    Completeness,
    EngineResult,
    TaskStatus,
)

CACHE_SCHEMA_VERSION = 2


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


@dataclass(frozen=True)
class CacheKeyInputs:
    engine: str
    engine_version: str
    executable_sha256: str
    rules_fingerprint: str
    argv: list[str]
    scan_depth: dict[str, Any]
    content_hash: str
    canonical_path: str
    source_context_hash: str
    timeout_seconds: int
    devkit_version: str = __version__
    schema_version: int = CACHE_SCHEMA_VERSION

    def key(self) -> str:
        payload = {
            "cache_schema_version": self.schema_version,
            "devkit_version": self.devkit_version,
            "engine": self.engine,
            "engine_version": self.engine_version,
            "executable_sha256": self.executable_sha256,
            "rules_fingerprint": self.rules_fingerprint,
            "argv": self.argv,
            "scan_depth": self.scan_depth,
            "content_hash": self.content_hash,
            "canonical_path": self.canonical_path,
            "source_context_hash": self.source_context_hash,
            "timeout_seconds": self.timeout_seconds,
        }
        return hashlib.sha256(
            json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()


def executable_sha256(path: str | None) -> str:
    if not path:
        return "UNKNOWN"
    try:
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()
    except OSError:
        return "UNKNOWN"


def source_context_hash(asset) -> str:
    payload = {
        "agents": sorted(getattr(asset, "agents", []) or []),
        "aliases": sorted(getattr(asset, "aliases", []) or []),
        "categories": sorted(getattr(asset, "categories", []) or []),
    }
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()


class ScanCache:
    def __init__(
        self,
        db: Database | None,
        *,
        ttl_days: int = 7,
        evidence_dir: Path | None = None,
        usable: bool = True,
    ) -> None:
        self.db = db
        self.ttl_days = max(1, int(ttl_days))
        self.evidence_dir = evidence_dir
        self.usable = usable and db is not None
        self.hits = 0
        self.misses = 0

    @property
    def enabled(self) -> bool:
        return self.usable

    def get(self, key: str) -> EngineResult | None:
        if not self.usable:
            return None
        row = self.db.execute(
            "SELECT * FROM scan_cache WHERE cache_key = ?", (key,)
        ).fetchone()
        if row is None:
            self.misses += 1
            return None
        try:
            expires = datetime.fromisoformat(row["expires_at"])
        except ValueError:
            self.delete(key)
            self.misses += 1
            return None
        if expires.tzinfo is None or expires <= _utcnow():
            self.delete(key)
            self.misses += 1
            return None
        evidence = Path(row["evidence_path"]) if row["evidence_path"] else None
        if evidence is None or evidence.is_symlink() or not evidence.is_file() or (self.evidence_dir is not None and evidence.resolve().parent != self.evidence_dir.resolve()):
            self.delete(key)
            self.misses += 1
            return None
        try:
            digest = hashlib.sha256(evidence.read_bytes()).hexdigest()
        except OSError:
            self.delete(key)
            self.misses += 1
            return None
        if digest != row["evidence_sha256"]:
            self.delete(key)
            self.misses += 1
            return None
        try:
            payload = json.loads(row["result_json"])
            result = EngineResult.from_dict(payload)
        except (ValueError, TypeError):
            self.delete(key)
            self.misses += 1
            return None
        # The original report directory may have been moved after the scan.
        result.evidence_path = str(evidence)
        result.evidence_sha256 = digest
        result.cache_hit = True
        self.hits += 1
        return result

    def put(
        self,
        key: str,
        result: EngineResult,
        *,
        evidence_path: Path | str,
        evidence_sha256: str,
        engine_version: str,
        rules_fingerprint: str,
        content_hash: str,
        context_hash: str,
    ) -> bool:
        """Store only complete, explainable results.

        Timeouts, parse failures, config errors and unknown rule fingerprints
        never become a cache hit.
        """
        if not self.usable:
            return False
        if result.status.failed or result.status is TaskStatus.PARTIAL:
            return False
        if result.completeness is not Completeness.COMPLETE:
            return False
        if rules_fingerprint == "UNKNOWN" or engine_version == "UNKNOWN":
            return False
        if not content_hash or not Path(evidence_path).is_file():
            return False
        now = _utcnow()
        expires = now + timedelta(days=self.ttl_days)
        payload = result.to_dict()
        payload["cache_hit"] = False
        try:
            self.db.execute(
                "INSERT OR REPLACE INTO scan_cache("
                "cache_key, engine, engine_version, rules_fingerprint, content_hash,"
                "context_hash, status, completeness, evidence_path, evidence_sha256,"
                "result_json, created_at, expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    key,
                    result.engine,
                    engine_version,
                    rules_fingerprint,
                    content_hash,
                    context_hash,
                    result.status.value,
                    result.completeness.value,
                    str(evidence_path),
                    evidence_sha256,
                    json.dumps(payload, ensure_ascii=False),
                    _iso(now),
                    _iso(expires),
                ),
            )
            self.db.commit()
            return True
        except Exception:
            try:
                self.db.conn.rollback()
            except Exception:
                pass
            return False

    def delete(self, key: str) -> None:
        if not self.usable:
            return
        try:
            self.db.execute("DELETE FROM scan_cache WHERE cache_key = ?", (key,))
            self.db.commit()
        except Exception:
            pass

    def purge_expired(self) -> int:
        if not self.usable:
            return 0
        try:
            cursor = self.db.execute(
                "DELETE FROM scan_cache WHERE expires_at <= ?", (_iso(_utcnow()),)
            )
            self.db.commit()
            return int(cursor.rowcount or 0)
        except Exception:
            return 0


class NullCache(ScanCache):
    def __init__(self) -> None:
        super().__init__(None, usable=False)
