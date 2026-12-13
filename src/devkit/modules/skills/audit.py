"""Audit orchestration: inventory, cache lookup, engine execution, reports.

SQLite access stays on the main thread.  Workers only run one external scanner
and write their own evidence/meta files; cache writes happen after collection.
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from devkit import __version__
from devkit.core.db import Database, open_database
from devkit.modules.skills import cache as cache_mod
from devkit.modules.skills import report as report_mod
from devkit.modules.skills import runner as runner_mod
from devkit.modules.skills.engines import EngineAdapter, default_adapters
from devkit.modules.skills.impact import assess_impact
from devkit.modules.skills.inventory import (
    Asset,
    discover_assets,
    load_roots,
)
from devkit.modules.skills.models import (
    AuditRun,
    Completeness,
    EngineResult,
    SkillAudit,
    TaskStatus,
)
from devkit.modules.skills.review import ReviewStore
from devkit.modules.skills.source import assess_source

ProgressFn = Callable[[str, dict[str, Any]], None]
RunFn = Callable[..., runner_mod.ProcessResult]


@dataclass
class ScanOptions:
    output_dir: Path = Path("~/Downloads")
    db_path: Path | None = Path("~/.local/share/devkit/devkit.db")
    cache_evidence_dir: Path = Path("~/.cache/devkit/skills-evidence")
    extra: list[str] = field(default_factory=list)
    jobs: int = 4
    timeout: int = 180
    no_cache: bool = False
    refresh: bool = False
    cache_ttl_days: int = 7
    engines: list[str] = field(default_factory=lambda: ["cisco", "nvidia"])
    inventory_only: bool = False
    open_report: bool = True
    limit: int | None = None
    roots: list | None = None
    no_open: bool = False
    busy_timeout_ms: int = 5000
    full: bool = False

    def __post_init__(self) -> None:
        self.output_dir = Path(self.output_dir).expanduser()
        if self.db_path is not None:
            self.db_path = Path(self.db_path).expanduser()
        self.cache_evidence_dir = Path(self.cache_evidence_dir).expanduser()
        self.jobs = max(1, min(32, int(self.jobs)))
        self.timeout = max(1, int(self.timeout))
        self.cache_ttl_days = max(1, int(self.cache_ttl_days))


def _utcnow() -> str:
    return datetime.now(UTC).isoformat()


def _run_id() -> str:
    return "run-" + datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _write_meta(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.chmod(0o600)
    os.replace(tmp, path)


def _record_assets(
    db: Database,
    assets: list[Asset],
    seen_at: str,
    source_statuses: dict[str, str] | None = None,
) -> None:
    source_statuses = source_statuses or {}
    with db.transaction() as conn:
        for asset in assets:
            conn.execute(
                "INSERT OR REPLACE INTO skill_assets("
                "asset_id, canonical_path, display_name, content_hash, fingerprint_status,"
                "source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
                (
                    asset.asset_id,
                    asset.canonical_path,
                    asset.name,
                    asset.content_hash,
                    asset.fingerprint_status,
                    source_statuses.get(asset.asset_id, "UNKNOWN"),
                    seen_at,
                ),
            )
            conn.execute("DELETE FROM skill_sources WHERE asset_id = ?", (asset.asset_id,))
            sources = asset.sources or [
                {
                    "agent": agent,
                    "alias": alias,
                    "category": ",".join(asset.categories) or "未分类",
                }
                for alias in sorted(set(asset.aliases) | set(asset.copies))
                for agent in (asset.agents or ["Unknown"])
            ]
            for source in sources:
                conn.execute(
                    "INSERT OR REPLACE INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at)"
                    " VALUES(?,?,?,?,?)",
                    (
                        asset.asset_id,
                        source.get("agent") or "Unknown",
                        source.get("alias") or asset.canonical_path,
                        source.get("category") or "未分类",
                        seen_at,
                    ),
                )


def _record_run_start(db: Database, run_id: str, scope: str, started_at: str) -> None:
    with db.transaction() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO runs(run_id, module, scope, status, started_at)"
            " VALUES(?,?,?,?,?)",
            (run_id, "skills", scope, "running", started_at),
        )


def _record_run_end(
    db: Database,
    run_id: str,
    status: str,
    finished_at: str,
    report_path: str,
    summary: dict[str, Any],
) -> None:
    with db.transaction() as conn:
        conn.execute(
            "UPDATE runs SET status=?, finished_at=?, report_path=?, summary_json=? WHERE run_id=?",
            (
                status,
                finished_at,
                report_path,
                json.dumps(summary, ensure_ascii=False),
                run_id,
            ),
        )


def _record_task(
    db: Database,
    run_id: str,
    asset: Asset,
    result: EngineResult,
    result_path: str,
    created_at: str,
) -> None:
    try:
        with db.transaction() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO scan_tasks("
                "run_id, task_id, asset_id, engine, status, risk_level, completeness,"
                "elapsed_ms, cache_hit, exit_code, result_path, error, created_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    run_id,
                    f"{asset.asset_id}:{result.engine}",
                    asset.asset_id,
                    result.engine,
                    result.status.value,
                    result.risk_level.value,
                    result.completeness.value,
                    result.elapsed_ms,
                    1 if result.cache_hit else 0,
                    result.exit_code,
                    result_path,
                    result.error,
                    created_at,
                ),
            )
    except Exception:
        pass


def _record_findings(
    db: Database,
    run_id: str,
    asset: Asset,
    result: EngineResult,
    created_at: str,
) -> None:
    rows = []
    for finding in [*result.findings, *result.suppressed]:
        if not finding.fingerprint:
            continue
        rows.append(
            (
                run_id,
                asset.asset_id,
                result.engine,
                finding.rule_id,
                finding.fingerprint,
                finding.normalized_severity,
                finding.disposition.value,
                finding.review_status.value,
                finding.title,
                finding.file,
                finding.line,
                finding.content_hash,
                result.engine_version,
                result.rules_fingerprint,
                result.evidence_path,
                json.dumps(finding.to_dict(), ensure_ascii=False),
                created_at,
            )
        )
    if not rows:
        return
    try:
        with db.transaction() as conn:
            conn.executemany(
                "INSERT OR REPLACE INTO skill_findings("
                "run_id, asset_id, engine, rule_id, finding_fingerprint, severity,"
                "disposition, review_status, title, file, line, content_hash,"
                "engine_version, rules_fingerprint, evidence_path, raw_json, created_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                rows,
            )
    except Exception:
        pass


def _missing_engine_result(adapter: EngineAdapter, probe_error: str) -> EngineResult:
    return EngineResult(
        engine=adapter.engine,
        display_name=adapter.display_name,
        status=TaskStatus.MISSING_ENGINE,
        completeness=Completeness.FAILED,
        completeness_detail=probe_error or "scanner is not installed",
        error=probe_error or "scanner is not installed",
        scan_depth=adapter.describe_depth(),
    )


def _copy_evidence(source: Path, target: Path) -> str:
    target.parent.mkdir(parents=True, exist_ok=True)
    data = source.read_bytes()
    tmp = target.with_suffix(target.suffix + ".tmp")
    tmp.write_bytes(data)
    tmp.chmod(0o600)
    os.replace(tmp, target)
    return _sha256(data)


def _findings_fingerprint(result: EngineResult, content_hash: str | None) -> None:
    for finding in list(result.findings) + list(result.suppressed):
        finding.ensure_fingerprint(content_hash)


def _worker(
    *,
    adapter: EngineAdapter,
    asset: Asset,
    engine: str,
    artifact: Path,
    meta_path: Path,
    probe,
    timeout: int,
    run_dir: Path,
    run_fn: RunFn,
) -> EngineResult:
    argv: list[str] = []
    try:
        argv = adapter.build_argv(asset.canonical_path, str(artifact))
    except Exception as exc:
        return EngineResult(
            engine=adapter.engine,
            display_name=adapter.display_name,
            status=TaskStatus.MISSING_ENGINE,
            completeness=Completeness.FAILED,
            completeness_detail=str(exc),
            error=str(exc),
        )
    artifact.parent.mkdir(parents=True, exist_ok=True)
    proc = run_fn(argv, timeout=timeout, cwd=run_dir)
    if proc.timed_out:
        result = EngineResult(
            engine=adapter.engine,
            display_name=adapter.display_name,
            engine_version=probe.version,
            rules_fingerprint=probe.rules_fingerprint,
            status=TaskStatus.TIMEOUT,
            exit_code=None,
            elapsed_ms=proc.elapsed_ms,
            completeness=Completeness.FAILED,
            completeness_detail=f"扫描超时（>{timeout}s）",
            error=f"timeout after {timeout}s",
            command=argv,
            scan_depth=adapter.describe_depth(),
        )
        _write_meta(
            meta_path,
            {
                "engine": engine,
                "argv": argv,
                "exit_code": None,
                "timed_out": True,
                "elapsed_ms": proc.elapsed_ms,
                "stderr_bytes": len(proc.stderr),
            },
        )
        return result
    if proc.error and proc.exit_code is None:
        result = EngineResult(
            engine=adapter.engine,
            display_name=adapter.display_name,
            engine_version=probe.version,
            rules_fingerprint=probe.rules_fingerprint,
            status=TaskStatus.EXIT_ERROR,
            exit_code=None,
            elapsed_ms=proc.elapsed_ms,
            completeness=Completeness.FAILED,
            completeness_detail=proc.error,
            error=proc.error,
            command=argv,
            scan_depth=adapter.describe_depth(),
        )
        _write_meta(
            meta_path,
            {
                "engine": engine,
                "argv": argv,
                "exit_code": None,
                "error": proc.error,
                "elapsed_ms": proc.elapsed_ms,
                "stderr_bytes": len(proc.stderr),
            },
        )
        return result
    if not artifact.is_file():
        message = f"scanner did not produce a JSON artifact (exit={proc.exit_code})"
        result = EngineResult(
            engine=adapter.engine,
            display_name=adapter.display_name,
            engine_version=probe.version,
            rules_fingerprint=probe.rules_fingerprint,
            status=TaskStatus.EXIT_ERROR,
            exit_code=proc.exit_code,
            elapsed_ms=proc.elapsed_ms,
            completeness=Completeness.FAILED,
            completeness_detail=message,
            error=message,
            command=argv,
            scan_depth=adapter.describe_depth(),
        )
        _write_meta(
            meta_path,
            {
                "engine": engine,
                "argv": argv,
                "exit_code": proc.exit_code,
                "elapsed_ms": proc.elapsed_ms,
                "stderr_bytes": len(proc.stderr),
            },
        )
        return result
    try:
        raw = artifact.read_bytes()
    except OSError as exc:
        raw = b""
        read_error = str(exc)
    else:
        read_error = ""
    evidence_sha = _sha256(raw)
    result = adapter.parse(
        raw,
        proc.exit_code,
        engine_version=probe.version,
        rules_fingerprint=probe.rules_fingerprint,
        evidence_path=str(artifact),
        evidence_sha256=evidence_sha,
        command=argv,
        scan_depth=adapter.describe_depth(),
        content_hash=asset.content_hash,
        stderr="[omitted]" if proc.stderr else "",
    )
    result.elapsed_ms = proc.elapsed_ms
    result.exit_code = proc.exit_code
    if read_error:
        result.status = TaskStatus.EXIT_ERROR
        result.completeness = Completeness.FAILED
        result.error = f"cannot read artifact: {read_error}"
    _findings_fingerprint(result, asset.content_hash)
    _write_meta(
        meta_path,
        {
            "engine": engine,
            "argv": argv,
            "exit_code": proc.exit_code,
            "elapsed_ms": proc.elapsed_ms,
            "evidence_sha256": evidence_sha,
            "engine_version": probe.version,
            "rules_fingerprint": probe.rules_fingerprint,
            "stderr_bytes": len(proc.stderr),
            "stdout_bytes": len(proc.stdout),
            "status": result.status.value,
            "completeness": result.completeness.value,
        },
    )
    return result


def run_audit(
    options: ScanOptions,
    *,
    progress: ProgressFn | None = None,
    run_fn: RunFn | None = None,
    adapters: dict[str, EngineAdapter] | None = None,
) -> AuditRun:
    db = open_database(options.db_path, busy_timeout_ms=options.busy_timeout_ms) if options.db_path else None
    try:
        return _execute(options, db, progress, run_fn or runner_mod.run_process, adapters)
    finally:
        if db is not None:
            db.close()


def _execute(options: ScanOptions, db: Database | None, progress: ProgressFn | None,
             run_fn: RunFn, adapters: dict[str, EngineAdapter] | None) -> AuditRun:
    started = _utcnow()
    run_id = _run_id()
    run_dir = report_mod.create_run_dir(options.output_dir)
    cache = (
        cache_mod.NullCache()
        if options.no_cache or db is None
        else cache_mod.ScanCache(
            db,
            ttl_days=options.cache_ttl_days,
            evidence_dir=options.cache_evidence_dir,
        )
    )
    if options.cache_evidence_dir and not options.inventory_only and cache.enabled:
        try:
            existed = options.cache_evidence_dir.exists()
            options.cache_evidence_dir.mkdir(parents=True, exist_ok=True)
            if not existed:
                options.cache_evidence_dir.chmod(0o700)
        except OSError:
            pass

    roots = options.roots or load_roots(extra=options.extra)
    assets, coverage = discover_assets(roots, full=options.full, exclude_paths=[run_dir])
    if options.limit is not None:
        assets = assets[: max(0, int(options.limit))]
    source_assessments = {asset.asset_id: assess_source(asset, roots) for asset in assets}
    scope = f"{len(roots)} roots / {len(assets)} content-unique skills"
    if db is not None:
        _record_assets(
            db,
            assets,
            started,
            {
                asset_id: assessment.status.value
                for asset_id, assessment in source_assessments.items()
            },
        )
        _record_run_start(db, run_id, scope, started)

    selected = [name for name in options.engines if name in (adapters or default_adapters(options.engines))]
    adapter_map = adapters or default_adapters(selected)
    adapter_map = {name: adapter_map[name] for name in selected if name in adapter_map}
    probes = {} if options.inventory_only else {name: adapter.probe() for name, adapter in adapter_map.items()}
    engine_versions = {name: probe.version for name, probe in probes.items()}
    rules_fingerprints = {name: probe.rules_fingerprint for name, probe in probes.items()}

    if options.inventory_only:
        skills = [
            SkillAudit(
                asset_id=asset.asset_id,
                name=asset.name,
                path=asset.canonical_path,
                content_hash=asset.content_hash,
                agents=asset.agents,
                aliases=asset.aliases,
                categories=asset.categories,
                copies=asset.copies,
                source=source_assessments[asset.asset_id],
                impact=assess_impact(asset),
                engines={},
            )
            for asset in assets
        ]
        run = AuditRun(
            run_id=run_id,
            started_at=started,
            finished_at=_utcnow(),
            scope=scope,
            skills=skills,
            engine_versions=engine_versions,
            rules_fingerprints=rules_fingerprints,
            cache_enabled=False,
            inventory_only=True,
            coverage=[entry.__dict__ for entry in coverage],
            engine_probes={
                name: {
                    "installed": probe.installed,
                    "version": probe.version,
                    "executable": probe.executable,
                    "rules_fingerprint": probe.rules_fingerprint,
                    "error": probe.error,
                }
                for name, probe in probes.items()
            },
            options={
                "jobs": options.jobs,
                "timeout": options.timeout,
                "full": options.full,
                "inventory_only": True,
                "devkit_version": __version__,
            },
        )
        report_mod.write_reports(run, run_dir)
        if db is not None:
            _record_run_end(db, run_id, "ok", run.finished_at or _utcnow(), run.report_path, run.to_dict()["summary"])
        if progress:
            progress("finish", {"run": run})
        return run

    total_tasks = len(assets) * len(adapter_map)
    if progress:
        progress(
            "start",
            {
                "total_tasks": total_tasks,
                "skills": len(assets),
                "engines": engine_versions,
                "cache_enabled": cache.enabled,
            },
        )

    asset_map = {asset.asset_id: asset for asset in assets}
    results: dict[tuple[str, str], EngineResult] = {}
    pending: list[tuple[Asset, str, str, Path, Path]] = []  # asset, engine, cache_key, artifact, meta
    cache_inputs: dict[tuple[str, str], tuple[str, str]] = {}

    for asset in assets:
        context_hash = cache_mod.source_context_hash(asset)
        for engine, adapter in adapter_map.items():
            probe = probes[engine]
            artifact = run_dir / "artifacts" / "raw" / asset.asset_id / f"{engine}.json"
            meta_path = run_dir / "artifacts" / "meta" / asset.asset_id / f"{engine}.meta.json"
            if not probe.installed:
                results[(asset.asset_id, engine)] = _missing_engine_result(adapter, probe.error)
                continue
            key = ""
            if asset.content_hash and cache.enabled and probe.version!="UNKNOWN" and probe.rules_fingerprint!="UNKNOWN":
                inputs = cache_mod.CacheKeyInputs(
                    engine=engine,
                    engine_version=probe.version,
                    executable_sha256=cache_mod.executable_sha256(probe.executable),
                    rules_fingerprint=probe.rules_fingerprint,
                    argv=adapter.cache_argv(),
                    scan_depth=adapter.describe_depth(),
                    content_hash=asset.content_hash,
                    canonical_path=asset.canonical_path,
                    source_context_hash=context_hash,
                    timeout_seconds=options.timeout,
                )
                key = inputs.key()
                cache_inputs[(asset.asset_id, engine)] = (
                    key,
                    context_hash,
                )
            cached = None if options.refresh or options.no_cache or not key else cache.get(key)
            if cached is not None:
                try:
                    digest = _copy_evidence(Path(cached.evidence_path), artifact)
                    if digest != cached.evidence_sha256:
                        raise OSError("cache evidence changed during copy")
                    cached.evidence_path = str(artifact)
                    cached.evidence_sha256 = digest
                    cached.cache_hit = True
                    cached.elapsed_ms = 0
                    cached.command = adapter.build_argv(
                        asset.canonical_path, str(artifact)
                    )
                    results[(asset.asset_id, engine)] = cached
                    _write_meta(
                        meta_path,
                        {
                            "engine": engine,
                            "cache_hit": True,
                            "cache_key": key,
                            "evidence_sha256": digest,
                            "argv": adapter.build_argv(asset.canonical_path, str(artifact)),
                        },
                    )
                    if progress:
                        progress(
                            "engine_done",
                            {"skill": asset.name, "engine": engine, "result": cached},
                        )
                    continue
                except OSError:
                    cache.hits -= 1
                    results.pop((asset.asset_id,engine),None)
                    cache.delete(key)
            pending.append((asset, engine, key, artifact, meta_path))

    interrupted = False
    if pending:
        pool = ThreadPoolExecutor(max_workers=options.jobs)
        futures = {}
        try:
            for asset, engine, key, artifact, meta_path in pending:
                adapter = adapter_map[engine]
                probe = probes[engine]
                futures[
                    pool.submit(
                        _worker,
                        adapter=adapter,
                        asset=asset,
                        engine=engine,
                        artifact=artifact,
                        meta_path=meta_path,
                        probe=probe,
                        timeout=options.timeout,
                        run_dir=run_dir,
                        run_fn=run_fn,
                    )
                ] = (asset, engine, key)
            for future in as_completed(futures):
                asset, engine, key = futures[future]
                try:
                    result = future.result()
                except Exception as exc:  # worker bug must not kill the report
                    result = EngineResult(
                        engine=engine,
                        display_name=adapter_map[engine].display_name,
                        status=TaskStatus.EXIT_ERROR,
                        completeness=Completeness.FAILED,
                        completeness_detail=f"worker error: {exc}",
                        error=f"worker error: {exc}",
                    )
                results[(asset.asset_id, engine)] = result
                if progress:
                    progress("engine_done", {"skill": asset.name, "engine": engine, "result": result})
        except KeyboardInterrupt:
            interrupted = True
            for future in futures:
                future.cancel()
            runner_mod.terminate_active()
        finally:
            pool.shutdown(wait=True, cancel_futures=interrupted)

    # Any task that never produced a result (interrupt/cancel) is explicitly
    # incomplete, never silently treated as clean.
    for asset in assets:
        for engine, adapter in adapter_map.items():
            if (asset.asset_id, engine) not in results:
                results[(asset.asset_id, engine)] = EngineResult(
                    engine=engine,
                    display_name=adapter.display_name,
                    status=TaskStatus.INTERRUPTED if interrupted else TaskStatus.EXIT_ERROR,
                    completeness=Completeness.FAILED,
                    completeness_detail="interrupted before completion" if interrupted else "no result",
                    error="interrupted" if interrupted else "no result",
                )

    # Cache writes and DB task rows happen on the main thread only.
    for (asset_id, engine), result in results.items():
        asset = asset_map.get(asset_id)
        if asset is None:
            continue
        if not result.cache_hit and result.status is TaskStatus.OK and result.completeness is Completeness.COMPLETE:
            key_ctx = cache_inputs.get((asset_id, engine))
            if key_ctx and cache.enabled and not options.no_cache:
                key, context_hash = key_ctx
                evidence = Path(result.evidence_path)
                if evidence.is_file():
                    cached_evidence = options.cache_evidence_dir / f"{key}.json"
                    try:
                        # A refresh may change timestamps and evidence even for the same key.
                        temporary = cached_evidence.with_suffix(f".{secrets.token_hex(8)}.tmp")
                        with temporary.open("xb") as stream:
                            os.fchmod(stream.fileno(), 0o600)
                            stream.write(evidence.read_bytes())
                        os.replace(temporary, cached_evidence)
                        cache.put(
                            key,
                            result,
                            evidence_path=cached_evidence,
                            evidence_sha256=result.evidence_sha256,
                            engine_version=result.engine_version,
                            rules_fingerprint=result.rules_fingerprint,
                            content_hash=asset.content_hash or "",
                            context_hash=context_hash,
                        )
                    except OSError:
                        pass
        if db is not None:
            recorded_at = _utcnow()
            _record_task(
                db,
                run_id,
                asset,
                result,
                result.evidence_path,
                recorded_at,
            )
            _record_findings(db, run_id, asset, result, recorded_at)

    review_store = ReviewStore(db)
    reviews = review_store.load()
    skills: list[SkillAudit] = []
    for asset in assets:
        skill_engines = {
            engine: results[(asset.asset_id, engine)]
            for engine in adapter_map
            if (asset.asset_id, engine) in results
        }
        skill = SkillAudit(
            asset_id=asset.asset_id,
            name=asset.name,
            path=asset.canonical_path,
            content_hash=asset.content_hash,
            agents=asset.agents,
            aliases=asset.aliases,
            categories=asset.categories,
            copies=asset.copies,
            source=source_assessments[asset.asset_id],
            impact=assess_impact(asset),
            engines=skill_engines,
        )
        for engine in skill_engines.values():
            if engine.status.failed:
                skill.incomplete_reasons.append(
                    f"{engine.engine}: {engine.status.value} {engine.error}".strip()
                )
            elif engine.completeness is not Completeness.COMPLETE:
                skill.incomplete_reasons.append(
                    f"{engine.engine}: {engine.completeness.value} {engine.completeness_detail}".strip()
                )
        review_store.apply(skill, reviews)
        skills.append(skill)

    run = AuditRun(
        run_id=run_id,
        started_at=started,
        finished_at=_utcnow(),
        scope=scope,
        skills=skills,
        engine_versions=engine_versions,
        rules_fingerprints=rules_fingerprints,
        cache_enabled=cache.enabled,
        cache_hits=cache.hits,
        interrupted=interrupted,
        coverage=[entry.__dict__ for entry in coverage],
        engine_probes={
            name: {
                "installed": probe.installed,
                "version": probe.version,
                "executable": probe.executable,
                "rules_fingerprint": probe.rules_fingerprint,
                "error": probe.error,
                "depth": probe.depth,
            }
            for name, probe in probes.items()
        },
        options={
            "jobs": options.jobs,
            "timeout": options.timeout,
            "full": options.full,
            "inventory_only": False,
            "devkit_version": __version__,
        },
    )
    report_mod.write_reports(run, run_dir)
    if db is not None:
        status = "interrupted" if interrupted else ("incomplete" if run.exit_code == 3 else "ok")
        _record_run_end(
            db,
            run_id,
            status,
            run.finished_at or _utcnow(),
            run.report_path,
            run.to_dict()["summary"],
        )
    if progress:
        progress("finish", {"run": run})
    return run
