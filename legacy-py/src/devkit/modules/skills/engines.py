"""Engine adapters: command construction, version/rules probing, parsing."""
from __future__ import annotations

import glob
import hashlib
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import ClassVar

from devkit.modules.skills import parsers
from devkit.modules.skills.models import EngineResult
from devkit.modules.skills.runner import run_process


@dataclass
class EngineProbe:
    engine: str
    display_name: str
    executable: str | None
    installed: bool
    version: str = "UNKNOWN"
    rules_fingerprint: str = "UNKNOWN"
    error: str = ""
    package_dir: str = ""
    depth: dict = field(default_factory=dict)


def _version_token(text: str) -> str:
    match = re.search(r"(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?)", text)
    return match.group(1) if match else "UNKNOWN"


def _find_package_dir(executable: str, package_name: str) -> Path | None:
    exe = Path(executable).resolve()
    for base in [exe.parent.parent, exe.parent.parent.parent]:
        for candidate in glob.glob(str(base / "lib" / "python*" / "site-packages" / package_name)):
            path = Path(candidate)
            if path.is_dir():
                return path
    # Fallback: scan a few levels for the package directory.
    for root in [exe.parent.parent]:
        for candidate in glob.glob(str(root / "lib" / "python*" / "site-packages" / "*")):
            if Path(candidate).name == package_name:
                return Path(candidate)
    return None


def hash_files(root: Path, patterns: list[str], *, limit: int = 20000) -> tuple[str, int, str]:
    """Hash relative path + bytes for selected rule/config files.

    Returns (fingerprint, file_count, error).  Unknown is explicit; callers must
    not store long-lived cache entries when the fingerprint is unknown.
    """
    paths: list[Path] = []
    seen: set[Path] = set()
    for pattern in patterns:
        for name in glob.glob(str(root / pattern), recursive=True):
            path = Path(name)
            if path.is_file():
                resolved = path.resolve()
                if resolved not in seen:
                    seen.add(resolved)
                    paths.append(path)
    if not paths:
        return "UNKNOWN", 0, "no rule files matched"
    if len(paths) > limit:
        return "UNKNOWN", len(paths), f"rule file count {len(paths)} exceeds limit {limit}"
    digest = hashlib.sha256()
    total = 0
    for path in sorted(paths, key=lambda p: str(p)):
        try:
            rel = path.relative_to(root).as_posix()
            data = path.read_bytes()
        except OSError as exc:
            return "UNKNOWN", len(paths), f"cannot read {path}: {exc}"
        total += len(data)
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        digest.update(hashlib.sha256(data).digest())
    return digest.hexdigest(), len(paths), f"{len(paths)} files, {total} bytes"


class EngineAdapter:
    engine = ""
    display_name = ""
    package_name = ""
    command_name = ""
    depth: ClassVar[dict] = {}

    def __init__(self, executable: str | None = None) -> None:
        self.executable = executable or shutil.which(self.command_name)
        self._probe: EngineProbe | None = None

    def build_argv(self, skill_path: str, artifact_path: str) -> list[str]:
        raise NotImplementedError

    def cache_argv(self) -> list[str]:
        """Arguments that affect scanner behavior, without run-specific paths."""
        raise NotImplementedError

    def parse(
        self,
        raw: bytes,
        exit_code: int | None,
        *,
        engine_version: str = "UNKNOWN",
        rules_fingerprint: str = "UNKNOWN",
        evidence_path: str = "",
        evidence_sha256: str = "",
        content_hash: str | None = None,
        stderr: str = "",
    ) -> EngineResult:
        raise NotImplementedError

    def probe(self) -> EngineProbe:
        if self._probe is not None:
            return self._probe
        if not self.executable:
            self._probe = EngineProbe(
                engine=self.engine,
                display_name=self.display_name,
                executable=None,
                installed=False,
                error=f"{self.command_name} not found on PATH",
                depth=dict(self.depth),
            )
            return self._probe
        try:
            proc = run_process([self.executable, "--version"], timeout=15)
            text = (proc.stdout + b"\n" + proc.stderr).decode("utf-8", "replace").strip()
            version = _version_token(text) if proc.exit_code == 0 else "UNKNOWN"
            package = _find_package_dir(self.executable, self.package_name)
            fingerprint = "UNKNOWN"
            error = ""
            if package is None:
                error = f"package directory for {self.package_name} not found"
            else:
                fingerprint, _count, error = self.rules_fingerprint(package)
            if version == "UNKNOWN" and proc.error:
                error = (error + "; " if error else "") + proc.error
            self._probe = EngineProbe(
                engine=self.engine,
                display_name=self.display_name,
                executable=str(Path(self.executable).resolve()),
                installed=True,
                version=version,
                rules_fingerprint=fingerprint,
                error=error,
                package_dir=str(package or ""),
                depth=dict(self.depth),
            )
        except OSError as exc:
            self._probe = EngineProbe(
                engine=self.engine,
                display_name=self.display_name,
                executable=self.executable,
                installed=False,
                error=str(exc),
                depth=dict(self.depth),
            )
        return self._probe

    def rules_fingerprint(self, package_dir: Path) -> tuple[str, int, str]:
        raise NotImplementedError

    def describe_depth(self) -> dict:
        return dict(self.depth)


class CiscoAdapter(EngineAdapter):
    engine = "cisco"
    display_name = "Cisco Skill Scanner"
    package_name = "skill_scanner"
    command_name = "skill-scanner"
    depth: ClassVar[dict] = {
        "behavioral": True,
        "static": True,
        "llm": False,
        "virustotal": False,
        "ai_defense": False,
        "osv": False,
        "gate_flags": False,
    }

    def build_argv(self, skill_path: str, artifact_path: str) -> list[str]:
        if not self.executable:
            raise FileNotFoundError("skill-scanner is not installed")
        return [
            self.executable,
            "scan",
            skill_path,
            "--use-behavioral",
            "--format",
            "json",
            "--output",
            artifact_path,
            "--compact",
        ]

    def cache_argv(self) -> list[str]:
        return [self.command_name, "scan", "--use-behavioral", "--format", "json", "--compact"]

    def rules_fingerprint(self, package_dir: Path) -> tuple[str, int, str]:
        patterns = [
            "data/*_policy.yaml",
            "data/packs/**/*.yaml",
            "data/packs/**/*.yml",
            "data/packs/**/*.yar",
            "data/taxonomy/**/*",
        ]
        return hash_files(package_dir, patterns)

    def parse(self, raw: bytes, exit_code: int | None, **kwargs) -> EngineResult:
        return parsers.parse_cisco(raw, exit_code, **kwargs)


class NvidiaAdapter(EngineAdapter):
    engine = "nvidia"
    display_name = "NVIDIA SkillSpector"
    package_name = "skillspector"
    command_name = "skillspector"
    depth: ClassVar[dict] = {
        "static": True,
        "yara": True,
        "llm": False,
        "transitive": False,
        "dependency_inspection": False,
        "mcp_registry": False,
        "gate_flags": False,
    }

    def build_argv(self, skill_path: str, artifact_path: str) -> list[str]:
        if not self.executable:
            raise FileNotFoundError("skillspector is not installed")
        return [
            self.executable,
            "scan",
            skill_path,
            "--no-llm",
            "--format",
            "json",
            "--output",
            artifact_path,
        ]

    def cache_argv(self) -> list[str]:
        return [self.command_name, "scan", "--no-llm", "--format", "json"]

    def rules_fingerprint(self, package_dir: Path) -> tuple[str, int, str]:
        patterns = [
            "yara_rules/**/*.yar",
            "yara_rules/**/*.yara",
            "yara_rules/**/*.b64",
            "nodes/analyzers/**/*.py",
            "scan_policy.py",
            "constants.py",
        ]
        return hash_files(package_dir, patterns)

    def parse(self, raw: bytes, exit_code: int | None, **kwargs) -> EngineResult:
        return parsers.parse_nvidia(raw, exit_code, **kwargs)


def default_adapters(only: list[str] | None = None) -> dict[str, EngineAdapter]:
    adapters: dict[str, EngineAdapter] = {
        "cisco": CiscoAdapter(),
        "nvidia": NvidiaAdapter(),
    }
    if only:
        wanted = set(only)
        adapters = {key: value for key, value in adapters.items() if key in wanted}
    return adapters
