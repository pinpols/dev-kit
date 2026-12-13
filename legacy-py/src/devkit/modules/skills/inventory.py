"""Skills inventory: explicit roots, content fingerprints and categories."""
from __future__ import annotations

import hashlib
import json
import os
import stat
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

HOME = Path.home()
PRUNE_NAMES = {
    ".git", "cache", "caches", "code cache", "gpucache", "logs", "log", "sessions",
    "session", "history", "indexeddb", "local storage", "service worker", "crashpad",
    "telemetry", "cookies", "blob_storage", "dist", "build", "__pycache__",
    "workspacestorage", "node_modules",
}
RUNTIME_NAMES = {"SingletonLock", "SingletonCookie", "SingletonSocket", "RunningChromeVersion"}
PLUGIN_PARTS = {"plugins", "extensions", "marketplace"}
CACHE_PARTS = {"cache", "caches", "backup", "backups", "history", "versions", "archive", "archives", "node_modules"}
BUILTIN_PARTS = {"builtin", "builtins", "bundled", "system", ".system", "default-skills"}
MANIFEST_NAMES = {
    "plugin.json", "marketplace.json", "mcp.json", ".mcp.json", "hooks.json",
    "extension.json", "package.json", "opencode.json", "opencode.jsonc",
    "settings.json", "config.toml",
}


@dataclass
class AgentRoot:
    agent: str
    path: Path
    declared: str


@dataclass
class Asset:
    asset_id: str
    path: str
    canonical_path: str
    name: str
    agents: list[str] = field(default_factory=list)
    aliases: list[str] = field(default_factory=list)
    categories: list[str] = field(default_factory=list)
    content_hash: str | None = None
    fingerprint_status: str = "OK"
    fingerprint_error: str = ""
    manifests: list[str] = field(default_factory=list)
    copies: list[str] = field(default_factory=list)
    sources: list[dict[str, str]] = field(default_factory=list)


@dataclass
class CoverageEntry:
    agent: str
    path: str
    status: str
    skills: int = 0
    warnings: list[str] = field(default_factory=list)


def _repo_config_path() -> Path:
    from devkit.core.config import resource

    return resource("agents.toml")


def load_roots(
    *,
    full: bool = False,
    config_path: Path | None = None,
    user_config: Path | None = None,
    extra: list[str] | None = None,
) -> list[AgentRoot]:
    """Load explicit skill roots.

    Repository defaults live in ``config/agents.toml``.  A user file can add or
    replace entries.  Relative paths are resolved against HOME; missing roots
    stay in coverage as MISSING, they are never created.
    """
    merged: dict[str, list[str]] = {}
    additional: dict[str,list[str]] = {}
    for path in [config_path or _repo_config_path(), user_config or HOME / ".config" / "devkit" / "agents.toml"]:
        if path is None or not path.is_file():
            continue
        try:
            with path.open("rb") as handle:
                data = tomllib.load(handle)
        except (OSError, tomllib.TOMLDecodeError) as exc:
            raise ValueError("invalid agents.toml") from exc
        if full:
            if not isinstance(data.get("full",{}),dict):
                raise ValueError("invalid full roots")
            for name, values in data.get("full", {}).items():
                if not isinstance(values,list) or not all(isinstance(item,str) and item.strip() not in ("",".","~","/") for item in values):
                    raise ValueError("invalid full roots")
                additional[name]=values
        skills = data.get("skills",{})
        if not isinstance(skills,dict):
            raise ValueError("invalid skill roots")
        if skills:
            for agent, paths in skills.items():
                if isinstance(paths, str):
                    paths = [paths]
                if not isinstance(paths,list) or not all(isinstance(x,str) and x.strip() not in ("",".","~","/") for x in paths):
                    raise ValueError("invalid skill path")
                merged[str(agent)] = paths
    if not merged:
        merged = {
            "CC Switch": [".cc-switch/skills"],
            "Global": [".agents/skills"],
            "Claude": [".claude/skills"],
            "Codex": [".codex/skills"],
            "DeepSeek": [".dsh/skills"],
            "Kimi": [".kimi-code/skills"],
            "ZCode": [".zcode/skills"],
            "WorkBuddy": [".workbuddy/skills", ".workbuddy-ai/skills"],
            "CodeBuddy": [".codebuddy/skills"],
            "Cursor": [".cursor/skills"],
            "Grok": [".grok/skills"],
            "OpenCode": [".config/opencode/skills"],
            "Pi": [".pi/agent/skills"],
            "Antigravity": [".gemini/skills", ".gemini/config/skills", ".gemini/antigravity/skills"],
            "Qoder": [".qoder/skills"],
            "Trae": [".trae/skills"],
        }
    for name, values in additional.items():
        merged.setdefault(name,[]).extend(values)
    roots: list[AgentRoot] = []
    for agent, paths in merged.items():
        for raw in paths:
            candidate = Path(raw).expanduser()
            if not candidate.is_absolute():
                candidate = HOME / candidate
            roots.append(AgentRoot(agent=agent, path=candidate, declared=raw))
    for raw in extra or []:
        candidate = Path(raw).expanduser()
        if not candidate.is_absolute():
            candidate = HOME / candidate
        roots.append(AgentRoot(agent="Custom", path=candidate, declared=raw))
    return roots


def _category(path: Path, agent: str, root: Path) -> str:
    parts = {part.lower() for part in path.parts}
    if parts & CACHE_PARTS:
        return "缓存/历史候选"
    if parts & PLUGIN_PARTS:
        return "插件附带候选"
    if parts & BUILTIN_PARTS:
        return "内置候选"
    if agent in {"CC Switch", "Custom"} or root.name.lower() in {"skills", "skill"}:
        return "用户目录候选"
    return "未分类"


def fingerprint_tree(path: Path) -> tuple[str | None, str, str]:
    """Hash relative paths, modes, sizes and full bytes.

    Returns (hash, status, error).  Any symlink or special file disables
    deduplication and long-lived caching for this asset.
    """
    def fail(exc: OSError) -> None:
        raise exc

    digest = hashlib.sha256()
    try:
        for current, dirs, files in os.walk(path, followlinks=False, onerror=fail):
            current_path = Path(current)
            dirs.sort()
            files.sort()
            for name in dirs + files:
                item = current_path / name
                try:
                    st = item.lstat()
                except OSError as exc:
                    return None, "ERROR", f"{item}: {exc}"
                rel = item.relative_to(path).as_posix()
                if stat.S_ISLNK(st.st_mode):
                    return None, "SYMLINK", f"内部符号链接不参与去重/缓存: {rel}"
                if not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)):
                    return None, "SPECIAL", f"特殊文件不参与去重/缓存: {rel}"
                digest.update(
                    json.dumps(
                        [rel, st.st_mode, st.st_size if stat.S_ISREG(st.st_mode) else 0],
                        ensure_ascii=True,
                    ).encode("utf-8")
                    + b"\0"
                )
                if stat.S_ISREG(st.st_mode):
                    with item.open("rb") as handle:
                        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                            digest.update(chunk)
        return digest.hexdigest(), "OK", ""
    except OSError as exc:
        return None, "ERROR", str(exc)


def _asset_id(content_hash: str | None, canonical: str) -> str:
    seed = content_hash or f"path:{canonical}"
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()[:24]


def discover_assets(
    roots: list[AgentRoot],
    *,
    full: bool = False,
    exclude_paths: list[Path] | None = None,
) -> tuple[list[Asset], list[CoverageEntry]]:
    prune = PRUNE_NAMES - {"cache","caches","history"} if full else PRUNE_NAMES
    exclude = [path.resolve() for path in (exclude_paths or [])]
    coverage: list[CoverageEntry] = []
    by_canonical: dict[str, Asset] = {}
    manifests: dict[str, set[str]] = {}

    for root in roots:
        entry = CoverageEntry(agent=root.agent, path=str(root.path), status="OK")
        coverage.append(entry)
        try:
            if not root.path.exists():
                entry.status = "MISSING"
                continue
            real_root = root.path.resolve(strict=True)
        except (OSError, RuntimeError) as exc:
            entry.status = "ERROR"
            entry.warnings.append(str(exc))
            continue
        if not real_root.is_dir():
            entry.status = "ERROR"
            entry.warnings.append("不是目录")
            continue

        seen_dirs: set[Path] = set()
        stack = [real_root]
        found: set[str] = set()
        while stack:
            current = stack.pop()
            try:
                real_current = current.resolve(strict=True)
            except (OSError, RuntimeError) as exc:
                entry.warnings.append(f"{current}: {exc}")
                continue
            if real_current in seen_dirs:
                continue
            seen_dirs.add(real_current)
            if any(real_current == path or path in real_current.parents for path in exclude):
                continue
            try:
                children = list(real_current.iterdir())
            except OSError as exc:
                entry.warnings.append(f"{current}: {exc}")
                continue
            for child in children:
                try:
                    if child.name in RUNTIME_NAMES:
                        continue
                    if child.is_symlink() and not child.exists():
                        entry.warnings.append(f"失效链接 {child}")
                        continue
                    if child.is_symlink() and child.is_dir():
                        # Do not traverse symlinked directories.  A symlinked
                        # skill root is resolved above; nested links are risky.
                        entry.warnings.append(f"未跟随符号链接目录 {child}")
                        continue
                    if child.is_dir():
                        if child.name.lower() not in prune:
                            stack.append(child)
                        continue
                    if child.name.lower() == "skill.md":
                        canonical = str(child.parent.resolve(strict=True))
                        found.add(canonical)
                        item = by_canonical.get(canonical)
                        if item is None:
                            item = Asset(
                                asset_id="",
                                path=str(child.parent),
                                canonical_path=canonical,
                                name=child.parent.name,
                            )
                            by_canonical[canonical] = item
                        _add_source(item, root.agent, str(child.parent), _category(child.parent, root.agent, root.path))
                    elif child.name.lower() in MANIFEST_NAMES:
                        key = str(child.resolve(strict=True))
                        manifests.setdefault(key, set()).add(root.agent)
                except (OSError, RuntimeError) as exc:
                    entry.warnings.append(f"{child}: {exc}")
        entry.skills = len(found)
        if entry.warnings:
            entry.status = "PARTIAL"
        elif not found:
            entry.status = "EMPTY"

    assets = list(by_canonical.values())
    for asset in assets:
        digest, status, error = fingerprint_tree(Path(asset.canonical_path))
        asset.content_hash = digest
        asset.fingerprint_status = status
        asset.fingerprint_error = error
        asset.asset_id = _asset_id(digest, asset.canonical_path)
        asset.agents = sorted(set(asset.agents))
        asset.aliases = sorted(set(asset.aliases))
        asset.categories = sorted(set(asset.categories))
        asset.manifests = sorted(
            path
            for path, _agents in manifests.items()
            if Path(path).is_relative_to(Path(asset.canonical_path))
        )
        asset.copies = [asset.canonical_path]

    # Content-identical copies at different paths are one audit unit, matching
    # the maintenance model.  All paths stay in aliases/copies and all agents
    # stay in the impact set.
    merged: dict[str, Asset] = {}
    for asset in assets:
        if asset.content_hash:
            key = "content:" + asset.content_hash
        else:
            key = "path:" + asset.canonical_path
        existing = merged.get(key)
        if existing is None:
            merged[key] = asset
            continue
        existing.agents = sorted(set(existing.agents) | set(asset.agents))
        existing.aliases = sorted(set(existing.aliases) | set(asset.aliases))
        existing.categories = sorted(set(existing.categories) | set(asset.categories))
        existing.copies = sorted(set(existing.copies) | set(asset.copies))
        existing.manifests = sorted(set(existing.manifests) | set(asset.manifests))
        existing.sources = _merge_sources(existing.sources, asset.sources)
        if asset.canonical_path < existing.canonical_path:
            previous = existing.canonical_path
            existing.canonical_path = asset.canonical_path
            existing.path = asset.path
            existing.name = asset.name
            # keep the representative path discoverable in the copies list
            existing.copies = sorted(set(existing.copies) | {previous})

    assets = sorted(merged.values(), key=lambda item: item.canonical_path)
    return assets, coverage


def _add_source(asset: Asset, agent: str, alias: str, category: str) -> None:
    if agent not in asset.agents:
        asset.agents.append(agent)
    if alias not in asset.aliases:
        asset.aliases.append(alias)
    if category not in asset.categories:
        asset.categories.append(category)
    source = {"agent": agent, "alias": alias, "category": category}
    if source not in asset.sources:
        asset.sources.append(source)


def _merge_sources(
    left: list[dict[str, str]], right: list[dict[str, str]]
) -> list[dict[str, str]]:
    merged: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()
    for item in [*left, *right]:
        key = (item.get("agent", ""), item.get("alias", ""), item.get("category", ""))
        if key in seen:
            continue
        seen.add(key)
        merged.append(dict(item))
    return merged
