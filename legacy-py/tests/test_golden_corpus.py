"""The golden corpus must match what the Python implementation produces now.

If a correctness fix changes behaviour on purpose, regenerate with
``uv run --no-sync python tests/golden/generate.py`` and review the diff.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_corpus_is_current(tmp_path: Path) -> None:
    subprocess.run([sys.executable, str(ROOT / "tests/golden/generate.py"), str(tmp_path)],
                   check=True, capture_output=True)
    fresh = json.loads((tmp_path / "corpus.json").read_text(encoding="utf-8"))
    kept = json.loads((ROOT / "tests/golden/corpus/corpus.json").read_text(encoding="utf-8"))
    assert fresh == kept
