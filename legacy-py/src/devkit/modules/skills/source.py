"""Offline source verification for a discovered skill.

No network calls, no signature magic: only local filesystem facts and the
minimal SKILL.md frontmatter needed to explain provenance.
"""
from __future__ import annotations

import os
import re
import stat
from pathlib import Path

from devkit.modules.skills.inventory import AgentRoot, Asset
from devkit.modules.skills.models import SourceAssessment, SourceStatus

_URL_RE = re.compile(r"https?://[^\s)\]>\"']+", re.IGNORECASE)
_FRONTMATTER_LIMIT = 32 * 1024


def _parse_frontmatter(text: str) -> dict[str, str]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    result: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip().lower()
        value = value.strip().strip("\"'")
        if key and value:
            result[key] = value
    return result


def _git_remote(path: Path) -> bool:
    """Record remote presence only; never surface URLs that may hold tokens."""
    config = path / ".git" / "config"
    try:
        text = config.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    return "[remote " in text or "\nremote " in text


def _git_head(path: Path) -> str:
    head = path / ".git" / "HEAD"
    try:
        text = head.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""
    if text.startswith("ref:"):
        ref = text.split(":", 1)[1].strip()
        try:
            return (path / ".git" / ref).read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return text


def _inside(path: Path, roots: list[Path]) -> bool:
    for root in roots:
        try:
            if path == root or root in path.parents:
                return True
        except OSError:
            continue
    return False


def assess_source(asset: Asset, roots: list[AgentRoot] | list[Path]) -> SourceAssessment:
    assessment = SourceAssessment()
    path = Path(asset.canonical_path)
    resolved_roots: list[Path] = []
    for root in roots:
        raw = root.path if isinstance(root, AgentRoot) else root
        try:
            resolved_roots.append(Path(raw).resolve())
        except OSError:
            continue

    if not path.exists():
        assessment.status = SourceStatus.BROKEN
        assessment.reasons.append("canonical path does not exist")
        return assessment
    if not path.is_dir():
        assessment.status = SourceStatus.BROKEN
        assessment.reasons.append("canonical path is not a directory")
        return assessment

    try:
        st = path.stat()
    except OSError as exc:
        assessment.status = SourceStatus.UNKNOWN
        assessment.reasons.append(f"cannot stat canonical path: {exc}")
        return assessment

    assessment.owner_ok = st.st_uid == os.getuid()
    if not assessment.owner_ok:
        assessment.reasons.append(f"所有者 uid={st.st_uid} 不是当前用户")
    if not _inside(path.resolve(), resolved_roots):
        assessment.reasons.append("canonical path is outside configured skill roots")
    if st.st_mode & 0o002:
        assessment.writable_by_others = True
        assessment.reasons.append("skill directory is world-writable")
    elif st.st_mode & 0o020:
        assessment.reasons.append("skill directory is group-writable")
    if st.st_mode & 0o6000:
        assessment.reasons.append("skill directory has setuid/setgid bits")

    try:
        for current, dirs, files in os.walk(path, followlinks=False):
            current_path = Path(current)
            dirs.sort()
            files.sort()
            for name in dirs + files:
                item = current_path / name
                try:
                    item_st = item.lstat()
                except OSError as exc:
                    assessment.reasons.append(f"无法读取 {item.relative_to(path)}: {exc}")
                    continue
                assessment.file_count += 1
                if name.startswith("."):
                    assessment.hidden_files += 1
                if stat.S_ISLNK(item_st.st_mode):
                    assessment.symlinks += 1
                    try:
                        target = item.resolve(strict=True)
                        if not _inside(target, [path]):
                            assessment.reasons.append(
                                f"符号链接越界: {item.relative_to(path)} -> {target}"
                            )
                    except (OSError, RuntimeError):
                        assessment.reasons.append(
                            f"失效符号链接: {item.relative_to(path)}"
                        )
                    continue
                if not (stat.S_ISDIR(item_st.st_mode) or stat.S_ISREG(item_st.st_mode)):
                    assessment.special_files += 1
                    assessment.reasons.append(f"特殊文件: {item.relative_to(path)}")
                    continue
                if stat.S_ISREG(item_st.st_mode):
                    assessment.total_bytes += item_st.st_size
                    if item_st.st_mode & 0o111:
                        assessment.executable_files += 1
                    if item_st.st_mode & 0o022:
                        assessment.reasons.append(
                            f"可被组/其他用户写入: {item.relative_to(path)}"
                        )
                    if item_st.st_mode & 0o6000:
                        assessment.reasons.append(
                            f"setuid/setgid 文件: {item.relative_to(path)}"
                        )
    except OSError as exc:
        assessment.status = SourceStatus.UNKNOWN
        assessment.reasons.append(f"source walk failed: {exc}")
        return assessment

    skill_md = path / "SKILL.md"
    front = {}
    try:
        text = skill_md.read_text(encoding="utf-8", errors="replace")
        front = _parse_frontmatter(text[:_FRONTMATTER_LIMIT])
        assessment.external_urls = len(set(_URL_RE.findall(text)))
    except OSError as exc:
        assessment.reasons.append(f"cannot read SKILL.md: {exc}")

    assessment.declared_name = front.get("name", "")
    assessment.declared_version = front.get("version", "")
    assessment.declared_license = front.get("license", "")
    assessment.allowed_tools = front.get("allowed-tools", "")
    if assessment.declared_name and assessment.declared_name != path.name:
        assessment.advisories.append(
            f"frontmatter name={assessment.declared_name!r} 与目录名 {path.name!r} 不一致"
        )
    if not assessment.declared_license:
        assessment.advisories.append("SKILL.md 未声明 license")
    broad_tools = {"*", "bash", "shell", "write", "edit", "execute"}
    declared_tools = {
        token.strip().lower()
        for token in re.split(r"[,;\[\]\s]+", assessment.allowed_tools)
        if token.strip()
    }
    if declared_tools & broad_tools:
        assessment.advisories.append(
            f"allowed-tools 声明较宽：{assessment.allowed_tools}"
        )
    if assessment.external_urls:
        assessment.advisories.append(f"包含 {assessment.external_urls} 个外部 URL（未联网验证）")
    if assessment.executable_files:
        assessment.advisories.append(f"包含 {assessment.executable_files} 个可执行文件")
    if assessment.hidden_files:
        assessment.advisories.append(f"包含 {assessment.hidden_files} 个隐藏文件")
    if assessment.symlinks:
        assessment.advisories.append(f"包含 {assessment.symlinks} 个符号链接（不参与去重/缓存）")
    if assessment.total_bytes > 10 * 1024 * 1024 or assessment.file_count > 2000:
        assessment.large_asset = True
        assessment.advisories.append(
            f"LARGE_ASSET: {assessment.file_count} 个文件 / "
            f"{assessment.total_bytes / (1024 * 1024):.1f} MiB；仍会扫描，不跳过"
        )
    assessment.git_head = _git_head(path)
    assessment.git_remote = _git_remote(path)

    if not assessment.reasons:
        assessment.status = SourceStatus.ADVISORY if assessment.advisories else SourceStatus.VERIFIED_LOCAL
    else:
        assessment.status = SourceStatus.SUSPICIOUS
    return assessment
