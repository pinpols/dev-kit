from __future__ import annotations

import sys
from pathlib import Path

from skill_helpers import fixture_bytes, make_skill_tree

from devkit.core.db import Database
from devkit.modules.skills.audit import ScanOptions, run_audit
from devkit.modules.skills.engines import EngineAdapter, EngineProbe
from devkit.modules.skills.inventory import AgentRoot
from devkit.modules.skills.models import Completeness, RiskLevel, TaskStatus, Verdict
from devkit.modules.skills.parsers import parse_cisco, parse_nvidia
from devkit.modules.skills.runner import ProcessResult


class FakeAdapter(EngineAdapter):
    def __init__(self, engine: str, display: str, fixture: str, exit_code: int = 0, *, timed_out: bool = False):
        super().__init__(executable=sys.executable)
        self.engine = engine
        self.display_name = display
        self.fixture = fixture
        self.exit_code = exit_code
        self.timed_out = timed_out
        self.calls = 0

    def probe(self) -> EngineProbe:
        return EngineProbe(
            engine=self.engine,
            display_name=self.display_name,
            executable=sys.executable,
            installed=True,
            version="9.9.9",
            rules_fingerprint="rules-1",
            error="",
            package_dir="",
            depth=dict(self.depth),
        )

    def build_argv(self, skill_path: str, artifact_path: str) -> list[str]:
        return [f"fake-{self.engine}", skill_path, artifact_path]

    def cache_argv(self) -> list[str]:
        return [f"fake-{self.engine}", "--scan"]

    def parse(self, raw, exit_code, **kwargs):
        parser = parse_cisco if self.engine == "cisco" else parse_nvidia
        return parser(raw, exit_code, **kwargs)


def writer(fixture: str, exit_code: int = 0, *, timed_out: bool = False):
    def run(argv, *, timeout, cwd=None):
        artifact = Path(argv[-1])
        artifact.parent.mkdir(parents=True, exist_ok=True)
        artifact.write_bytes(fixture_bytes(fixture))
        return ProcessResult(
            argv=argv,
            exit_code=None if timed_out else exit_code,
            stdout=b"",
            stderr=b"",
            elapsed_ms=3,
            timed_out=timed_out,
        )

    return run


def options(tmp_path: Path, root: Path, **overrides) -> ScanOptions:
    base = {
        "output_dir": tmp_path / "out",
        "db_path": tmp_path / "db.sqlite",
        "cache_evidence_dir": tmp_path / "cache",
        "roots": [AgentRoot("Test", root, "test")],
        "jobs": 1,
        "timeout": 10,
        "engines": ["cisco"],
    }
    base.update(overrides)
    return ScanOptions(**base)


def test_scan_writes_reports_db_and_cache_then_hits_cache(tmp_path):
    root = tmp_path / "root"
    make_skill_tree(root, "demo", body="demo body\n")
    adapter = FakeAdapter("cisco", "Cisco fake", "cisco_info.json", 0)
    run = run_audit(
        options(tmp_path, root),
        run_fn=writer("cisco_info.json"),
        adapters={"cisco": adapter},
    )
    assert run.skills[0].engines["cisco"].status is TaskStatus.OK
    assert run.skills[0].risk_level is RiskLevel.NONE
    assert run.skills[0].verdict is Verdict.ADVISORY_ONLY
    assert run.exit_code == 0
    assert Path(run.report_path).is_file()
    assert (Path(run.report_path).parent / "summary.md").is_file()
    assert (Path(run.report_path).parent / "findings.csv").is_file()

    db = Database(tmp_path / "db.sqlite").open()
    assert db.execute("SELECT COUNT(*) FROM scan_tasks").fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM skill_findings").fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM scan_cache").fetchone()[0] == 1
    db.close()

    # The SQLite row must point to verified cache evidence, not the original report.
    Path(run.report_path).parent.rename(tmp_path / "archived-report")

    def explode(*args, **kwargs):
        raise AssertionError("scanner should not run on a cache hit")

    run2 = run_audit(
        options(tmp_path, root),
        run_fn=explode,
        adapters={"cisco": FakeAdapter("cisco", "Cisco fake", "cisco_info.json", 0)},
    )
    assert run2.cache_hits == 1
    assert run2.skills[0].engines["cisco"].cache_hit is True
    assert run2.skills[0].verdict is Verdict.ADVISORY_ONLY


def test_timeout_is_incomplete_and_not_cached(tmp_path):
    root = tmp_path / "root"
    make_skill_tree(root, "slow")
    run = run_audit(
        options(tmp_path, root),
        run_fn=writer("cisco_clean.json", timed_out=True),
        adapters={"cisco": FakeAdapter("cisco", "Cisco fake", "cisco_clean.json")},
    )
    result = run.skills[0].engines["cisco"]
    assert result.status is TaskStatus.TIMEOUT
    assert result.completeness is Completeness.FAILED
    assert run.skills[0].verdict is Verdict.AUDIT_INCOMPLETE
    assert run.exit_code == 3
    db = Database(tmp_path / "db.sqlite").open()
    assert db.execute("SELECT COUNT(*) FROM scan_cache").fetchone()[0] == 0
    db.close()


def test_parse_error_is_incomplete_and_not_cached(tmp_path):
    root = tmp_path / "root"
    make_skill_tree(root, "broken")
    run = run_audit(
        options(tmp_path, root),
        run_fn=writer("cisco_truncated.json"),
        adapters={"cisco": FakeAdapter("cisco", "Cisco fake", "cisco_truncated.json")},
    )
    result = run.skills[0].engines["cisco"]
    assert result.status is TaskStatus.PARSE_ERROR
    assert result.completeness is Completeness.FAILED
    assert run.skills[0].verdict is Verdict.AUDIT_INCOMPLETE
    db = Database(tmp_path / "db.sqlite").open()
    assert db.execute("SELECT COUNT(*) FROM scan_cache").fetchone()[0] == 0
    db.close()


def test_dual_engine_divergence_with_writers(tmp_path):
    root = tmp_path / "root"
    make_skill_tree(root, "divergent", body="divergent body\n")
    cisco = FakeAdapter("cisco", "Cisco fake", "cisco_clean.json", 0)
    nvidia = FakeAdapter("nvidia", "NVIDIA fake", "nvidia_critical_partial.json", 1)

    def routed(argv, *, timeout, cwd=None):
        engine = argv[0].split("-")[-1]
        fixture = "cisco_clean.json" if engine == "cisco" else "nvidia_critical_partial.json"
        exit_code = 0 if engine == "cisco" else 1
        artifact = Path(argv[-1])
        artifact.parent.mkdir(parents=True, exist_ok=True)
        artifact.write_bytes(fixture_bytes(fixture))
        return ProcessResult(argv=argv, exit_code=exit_code, elapsed_ms=2)

    run = run_audit(
        options(tmp_path, root, engines=["cisco", "nvidia"]),
        run_fn=routed,
        adapters={"cisco": cisco, "nvidia": nvidia},
    )
    skill = run.skills[0]
    assert skill.divergent is True
    assert skill.review_required is True
    assert skill.risk_level is RiskLevel.CRITICAL
    assert skill.completeness is Completeness.PARTIAL
    assert skill.verdict is Verdict.REVIEW_REQUIRED
    assert run.exit_code == 3


def test_inventory_only_never_runs_scanners(tmp_path):
    root = tmp_path / "root"
    make_skill_tree(root, "inventory")
    adapter = FakeAdapter("cisco", "Cisco fake", "cisco_clean.json")

    def explode(*args, **kwargs):
        raise AssertionError("inventory-only must not run a scanner")

    adapter.probe = explode
    run = run_audit(
        options(tmp_path, root, inventory_only=True),
        run_fn=explode,
        adapters={"cisco": adapter},
    )
    assert run.inventory_only is True
    assert len(run.skills) == 1
    assert run.skills[0].engines == {}
    assert run.skills[0].completeness is Completeness.NOT_RUN
    assert run.review_count == 0
    assert run.exit_code == 0
    assert Path(run.report_path).is_file()
    run_dir = Path(run.report_path).parent
    summary = (run_dir / "summary.md").read_text(encoding="utf-8")
    assert "仅盘点模式未运行扫描器，因此没有风险结论" in summary
    assert "待复核 Skills" not in summary
    assert "| 风险 UNKNOWN | 1 |" not in summary
    page = (run_dir / "index.html").read_text(encoding="utf-8")
    assert "仅盘点：未调用扫描器" in page
    assert "— 未扫描" in page
    assert "data-risk=\"UNSCANNED\"" in page
    assert "待复核" not in page


def test_refresh_replaces_evidence_for_same_key(tmp_path):
    root = tmp_path / "root"
    make_skill_tree(root, "demo")
    for fixture in ("cisco_info.json", "cisco_clean.json"):
        run_audit(options(tmp_path, root, refresh=True), run_fn=writer(fixture),
                  adapters={"cisco": FakeAdapter("cisco", "test", fixture)})
    cached = run_audit(options(tmp_path, root), run_fn=writer("cisco_info.json"),
                       adapters={"cisco": FakeAdapter("cisco", "test", "cisco_clean.json")})
    assert cached.cache_hits == 1
    assert not cached.skills[0].engines["cisco"].findings
