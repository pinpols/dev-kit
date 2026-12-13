from devkit.core.status import Check
from devkit.modules.package.inspect import inspect_path

AGENTS = ("claude", "codex", "gemini", "kimi", "cursor", "opencode")


def inspect_agents(args) -> list[Check]:
    return inspect_path(AGENTS, args.action == "duplicates")
