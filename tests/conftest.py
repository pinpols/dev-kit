from __future__ import annotations

import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures" / "scans"

# Real exit codes recorded in fixture_manifest.json.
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


@pytest.fixture
def scans() -> Path:
    return FIXTURES
