"""Recoverable isolation: plan, move, verify, restore.  Never delete."""
from __future__ import annotations

import json
import os
import shutil
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from devkit.core.db import Database
from devkit.modules.skills.inventory import fingerprint_tree

DEFAULT_QUARANTINE = Path.home() / ".local" / "share" / "devkit" / "quarantine"
DEFAULT_PLANS = Path.home() / ".local" / "share" / "devkit" / "isolation-plans"


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


@dataclass
class IsolationPlan:
    plan_id: str
    isolation_id: str
    asset_id: str
    original_path: str
    real_path: str
    expected_hash: str | None
    agents: list[str]
    aliases: list[str]
    reason: str
    operator: str
    created_at: str
    quarantine_root: str
    status: str = "PLANNED"
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": 1,
            "plan_id": self.plan_id,
            "isolation_id": self.isolation_id,
            "asset_id": self.asset_id,
            "original_path": self.original_path,
            "real_path": self.real_path,
            "expected_hash": self.expected_hash,
            "agents": self.agents,
            "aliases": self.aliases,
            "reason": self.reason,
            "operator": self.operator,
            "created_at": self.created_at,
            "quarantine_root": self.quarantine_root,
            "status": self.status,
            "notes": self.notes,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> IsolationPlan:
        return cls(
            plan_id=str(data["plan_id"]),
            isolation_id=str(data["isolation_id"]),
            asset_id=str(data["asset_id"]),
            original_path=str(data["original_path"]),
            real_path=str(data["real_path"]),
            expected_hash=data.get("expected_hash"),
            agents=list(data.get("agents") or []),
            aliases=list(data.get("aliases") or []),
            reason=str(data.get("reason", "")),
            operator=str(data.get("operator", "")),
            created_at=str(data.get("created_at", "")),
            quarantine_root=str(data.get("quarantine_root", "")),
            status=str(data.get("status", "PLANNED")),
            notes=list(data.get("notes") or []),
        )


class IsolationError(RuntimeError):
    pass


def _current_hash(path: Path) -> str | None:
    digest, _status, _error = fingerprint_tree(path)
    return digest


def _inside(path: Path, roots: list[Path]) -> bool:
    for root in roots:
        try:
            if path == root or root in path.parents:
                return True
        except OSError:
            continue
    return False


def _load_asset(db: Database, asset_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM skill_assets WHERE asset_id = ?", (asset_id,)).fetchone()
    if row is None:
        raise IsolationError(f"asset {asset_id} is not recorded; run a scan first")
    aliases = sorted(
        {
            item["alias_path"]
            for item in db.execute(
                "SELECT alias_path FROM skill_sources WHERE asset_id = ?", (asset_id,)
            ).fetchall()
        }
    )
    distinct_reals: set[str] = set()
    for alias in aliases:
        try:
            distinct_reals.add(str(Path(alias).resolve(strict=True)))
        except (OSError, RuntimeError):
            continue
    if len(distinct_reals) > 1:
        raise IsolationError(
            "this asset has multiple independent copies; isolate one explicit path "
            "after reviewing each copy"
        )
    agents = [
        item["agent"]
        for item in db.execute(
            "SELECT DISTINCT agent FROM skill_sources WHERE asset_id = ?", (asset_id,)
        ).fetchall()
    ]
    return {
        "asset_id": row["asset_id"],
        "canonical_path": row["canonical_path"],
        "content_hash": row["content_hash"],
        "aliases": sorted(aliases),
        "agents": sorted(agents),
    }


def create_plan(
    db: Database | None,
    *,
    asset_id: str,
    reason: str,
    operator: str,
    roots: list[Path],
    quarantine_root: Path = DEFAULT_QUARANTINE,
    plans_dir: Path = DEFAULT_PLANS,
) -> IsolationPlan:
    if db is None:
        raise IsolationError("database is required to create an isolation plan")
    asset = _load_asset(db, asset_id)
    real = Path(asset["canonical_path"])
    if not real.exists() or not real.is_dir():
        raise IsolationError(f"canonical path is missing or not a directory: {real}")
    if not _inside(real.resolve(), roots):
        raise IsolationError("canonical path is outside configured skill roots")
    if not reason.strip():
        raise IsolationError("an isolation reason is required")
    current = _current_hash(real)
    expected = asset["content_hash"] or current
    if not current or not expected:
        raise IsolationError("cannot establish a stable content hash; refusing to isolate")
    if current != expected:
        raise IsolationError(
            "content changed since the scan; re-scan and review before isolating"
        )
    quarantine_root = quarantine_root.resolve()
    if quarantine_root == real or real in quarantine_root.parents:
        raise IsolationError("quarantine must be outside the target")
    now = _utcnow()
    isolation_id = "iso-" + now.strftime("%Y%m%d-%H%M%S") + "-" + _suffix()
    plan = IsolationPlan(
        plan_id="plan-" + _suffix(),
        isolation_id=isolation_id,
        asset_id=asset_id,
        original_path=asset["aliases"][0] if asset["aliases"] else str(real),
        real_path=str(real),
        expected_hash=expected,
        agents=asset["agents"],
        aliases=asset["aliases"],
        reason=" ".join(reason.split()),
        operator=operator,
        created_at=now.isoformat(),
        quarantine_root=str(quarantine_root),
        notes=[
            "plan only; nothing has been moved",
            "shared aliases will become unresolved after the real directory moves",
        ],
    )
    plans_created = not plans_dir.exists()
    plans_dir.mkdir(parents=True, exist_ok=True)
    if plans_created:
        try:
            plans_dir.chmod(0o700)
        except OSError:
            pass
    plan_path = plans_dir / f"{plan.plan_id}.json"
    plan_path.write_text(json.dumps(plan.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        plan_path.chmod(0o600)
    except OSError:
        pass
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO isolation_records("
            "isolation_id, plan_id, asset_id, original_path, real_path, quarantine_path,"
            "content_hash, status, reason, operator, manifest_path, created_at, updated_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                isolation_id,
                plan.plan_id,
                asset_id,
                plan.original_path,
                plan.real_path,
                str(quarantine_root / isolation_id),
                expected,
                "PLANNED",
                plan.reason,
                operator,
                str(plan_path),
                plan.created_at,
                plan.created_at,
            ),
        )
    return plan


def _read_plan(plan_path: Path) -> IsolationPlan:
    try:
        data = json.loads(plan_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise IsolationError(f"cannot read plan: {exc}") from exc
    try:
        return IsolationPlan.from_dict(data)
    except (KeyError,TypeError,AttributeError,ValueError) as exc:
        raise IsolationError("malformed isolation plan") from exc


def apply_plan(db: Database | None, plan_path: Path) -> dict[str, Any]:
    if db is None:
        raise IsolationError("database is required to apply an isolation plan")
    plan = _read_plan(plan_path)
    if plan.status != "PLANNED":
        raise IsolationError(f"plan status is {plan.status}, expected PLANNED")
    record = db.execute(
        "SELECT * FROM isolation_records WHERE plan_id = ?", (plan.plan_id,)
    ).fetchone()
    if record is None:
        raise IsolationError("plan is not recorded in the database; refusing to apply")
    if plan_path.is_symlink() or Path(record["manifest_path"]).absolute() != plan_path.absolute():
        raise IsolationError("plan file is not the one recorded for this plan id")
    if record["status"] != "PLANNED":
        raise IsolationError(f"recorded plan status is {record['status']}, expected PLANNED")
    if (
        record["isolation_id"] != plan.isolation_id
        or record["quarantine_path"] != str(Path(plan.quarantine_root) / plan.isolation_id)
        or record["reason"] != plan.reason
        or record["operator"] != plan.operator
        or str(record["asset_id"]) != plan.asset_id
        or str(record["real_path"]) != plan.real_path
        or str(record["content_hash"]) != str(plan.expected_hash)
    ):
        raise IsolationError("plan contents do not match the recorded plan; refusing to apply")
    real = Path(plan.real_path)
    if real.resolve() != real or not real.exists():
        raise IsolationError("target no longer exists")
    if _current_hash(real) != plan.expected_hash:
        raise IsolationError("target content changed after planning; refusing to move")
    root = Path(plan.quarantine_root)
    if root.resolve() != root:
        raise IsolationError("quarantine path changed after planning")
    root_created = not root.exists()
    root.mkdir(parents=True, exist_ok=True)
    if root_created:
        try:
            root.chmod(0o700)
        except OSError:
            pass
    if os.stat(real).st_dev != os.stat(root).st_dev:
        raise IsolationError("quarantine is on a different filesystem; refusing non-atomic move")
    quarantine = root / plan.isolation_id
    if quarantine.exists() or quarantine.is_symlink():
        raise IsolationError("quarantine destination already exists")
    payload = quarantine / "payload"
    manifest_path = quarantine / "manifest.json"
    quarantine.mkdir(mode=0o700)
    backup = quarantine / "backup"
    try:
        shutil.copytree(real, backup, symlinks=True)
        if _current_hash(backup) != plan.expected_hash or _current_hash(real) != plan.expected_hash:
            raise IsolationError("backup verification failed; no move attempted")
    except OSError as exc:
        raise IsolationError("backup failed; no move attempted") from exc
    try:
        os.rename(real, payload)
    except OSError as exc:
        try:
            quarantine.rmdir()
        except OSError:
            pass
        raise IsolationError(f"move failed: {exc}") from exc
    try:
        if _current_hash(payload) != plan.expected_hash:
            raise IsolationError("content changed during move")
        stat = payload.stat()
        manifest = {
            "schema_version": 1,
            "backup_path": str(backup),
            "isolation_id": plan.isolation_id,
            "plan_id": plan.plan_id,
            "asset_id": plan.asset_id,
            "original_path": plan.real_path,
            "display_path": plan.original_path,
            "aliases": plan.aliases,
            "agents": plan.agents,
            "content_hash": plan.expected_hash,
            "mode": oct(stat.st_mode & 0o7777),
            "uid": stat.st_uid,
            "gid": stat.st_gid,
            "reason": plan.reason,
            "operator": plan.operator,
            "created_at": plan.created_at,
            "applied_at": _utcnow().isoformat(),
            "type": "directory",
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        manifest_path.chmod(0o600)
        plan.status = "APPLIED"
        plan_path.write_text(json.dumps(plan.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
        with db.transaction() as conn:
            conn.execute(
                "UPDATE isolation_records SET quarantine_path=?, status=?, manifest_path=?,"
                " updated_at=? WHERE isolation_id=?",
                (str(quarantine), "APPLIED", str(manifest_path), _utcnow().isoformat(), plan.isolation_id),
            )
    except (Exception,KeyboardInterrupt) as exc:
        # Best-effort rollback: put the payload back only if the original path
        # is still free.  If rollback fails, leave the manifest for manual work.
        try:
            if real.resolve() == real and not real.exists() and not real.is_symlink():
                os.rename(payload, real)
        except OSError:
            pass
        if isinstance(exc,KeyboardInterrupt):
            raise
        raise IsolationError(f"apply failed and was rolled back when possible: {exc}") from exc
    return {
        "isolation_id": plan.isolation_id,
        "quarantine_path": str(quarantine),
        "manifest_path": str(manifest_path),
        "payload_returned": str(real),
        "status": "APPLIED",
    }


def restore(db: Database | None, isolation_id: str, *, operator: str) -> dict[str, Any]:
    if db is None:
        raise IsolationError("database is required to restore an isolation record")
    row = db.execute(
        "SELECT * FROM isolation_records WHERE isolation_id = ?", (isolation_id,)
    ).fetchone()
    if row is None:
        raise IsolationError(f"isolation record {isolation_id} not found")
    if row["status"] != "APPLIED":
        raise IsolationError(f"status is {row['status']}, expected APPLIED")
    quarantine = Path(row["quarantine_path"])
    payload = quarantine / "payload"
    manifest_path = quarantine / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise IsolationError(f"cannot read manifest: {exc}") from exc
    if not isinstance(manifest,dict) or str(manifest.get("isolation_id") or "") != isolation_id:
        raise IsolationError("manifest does not belong to this isolation record")
    if not isinstance(manifest.get("original_path"),str):
        raise IsolationError("invalid original path")
    original = Path(manifest["original_path"])
    if str(original) != row["real_path"] or original.resolve() != original:
        raise IsolationError("manifest original path does not match the recorded path")
    if original.exists() or original.is_symlink():
        raise IsolationError(
            "original path already exists; refusing to overwrite. Resolve manually."
        )
    if payload.resolve() != payload or not payload.exists():
        raise IsolationError("quarantined payload is missing")
    if row["content_hash"] != manifest.get("content_hash") or _current_hash(payload) != row["content_hash"]:
        raise IsolationError("quarantined payload hash does not match manifest")
    if not original.parent.exists():
        raise IsolationError("original parent directory is missing")
    try:
        os.rename(payload, original)
    except OSError as exc:
        raise IsolationError(f"restore move failed: {exc}") from exc
    try:
        restored_hash = _current_hash(original)
        if restored_hash != manifest.get("content_hash"):
            raise IsolationError("restored content hash mismatch")
        with db.transaction() as conn:
            conn.execute(
                "UPDATE isolation_records SET status=?, updated_at=? WHERE isolation_id=?",
                ("RESTORED", _utcnow().isoformat(), isolation_id),
            )
            conn.execute(
                "INSERT INTO review_events(review_id, action, payload_json, created_at)"
                " VALUES(?,?,?,?)",
                (
                    isolation_id,
                    "restore",
                    json.dumps({"operator": operator, "path": str(original)}, ensure_ascii=False),
                    _utcnow().isoformat(),
                ),
            )
    except (Exception,KeyboardInterrupt) as exc:
        if payload.exists() or payload.is_symlink():
            raise IsolationError("restore failed; manual reconciliation required") from exc
        os.rename(original, payload)
        if isinstance(exc,KeyboardInterrupt):
            raise
        raise IsolationError("restore failed; moved back to quarantine") from exc
    return {
        "isolation_id": isolation_id,
        "restored_path": str(original),
        "content_hash": restored_hash,
        "status": "RESTORED",
        "manifest_path": str(manifest_path),
    }


def list_records(db: Database | None) -> list[dict[str, Any]]:
    if db is None:
        return []
    rows = db.execute(
        "SELECT * FROM isolation_records ORDER BY created_at DESC"
    ).fetchall()
    return [dict(row) for row in rows]
