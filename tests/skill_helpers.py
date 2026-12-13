from __future__ import annotations

import json
from pathlib import Path

FIXTURES = Path(__file__).parent / "fixtures" / "scans"

EXIT_CODES = {
    "cisco_info.json": 0,
    "cisco_low_info.json": 0,
    "cisco_clean.json": 0,
    "cisco_truncated.json": 0,
    "nvidia_critical_partial.json": 1,
    "nvidia_medium_high.json": 0,
    "nvidia_low_high.json": 0,
    "nvidia_clean.json": 0,
}


def fixture_bytes(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def fixture_json(name: str) -> dict:
    return json.loads(fixture_bytes(name))


def parse_fixture(engine: str, name: str):
    from devkit.modules.skills.parsers import parse_cisco, parse_nvidia

    parser = parse_cisco if engine == "cisco" else parse_nvidia
    return parser(fixture_bytes(name), EXIT_CODES[name], content_hash="content-" + name)


def make_skill_tree(root: Path, name: str, *, body: str = "# Demo\n") -> Path:
    skill = root / name
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text(
        "---\nname: " + name + "\nlicense: MIT\n---\n\n" + body, encoding="utf-8"
    )
    (skill / "notes.txt").write_text(body, encoding="utf-8")
    return skill
