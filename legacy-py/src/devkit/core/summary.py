"""A dashboard must never initialize storage or treat history as live health."""

import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path


def latest(path: Path) -> dict:
    if not path.is_file():
        return {"state": "unchecked"}
    # Immutable readers must not silently ignore uncheckpointed changes.
    if any(Path(str(path) + suffix).exists() for suffix in ("-wal", "-journal")):
        return {"state": "busy"}
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    ) as conn:
        row = conn.execute(
            "SELECT finished_at,status,summary_json FROM runs WHERE module='skills' ORDER BY started_at DESC,rowid DESC LIMIT 1"
        ).fetchone()
    if not row:
        return {"state": "unchecked"}
    finished, status, raw = row
    if not finished:
        return {"state": "incomplete"}
    when = datetime.fromisoformat(finished)
    summary = json.loads(raw or "{}")
    if not isinstance(summary, dict) or when.tzinfo is None:
        raise ValueError("invalid summary")
    state = "stale" if datetime.now(UTC) - when > timedelta(days=1) else "recent"
    if status != "ok":
        state = "incomplete"
    return {
        "state": state,
        "finished_at": when.isoformat(),
        **{
            k: summary[k]
            for k in ("skills", "review_count", "complete_count")
            if type(summary.get(k)) is int
        },
    }


def describe(data: dict) -> str:
    label = {
        "unchecked": "未检查",
        "busy": "数据库有未合并日志，未读取",
        "incomplete": "上次任务未完成",
        "stale": "已超过 24 小时",
        "recent": "24 小时内",
        "unavailable": "无法读取",
    }[data["state"]]
    details = " · ".join(f"{k}={v}" for k, v in data.items() if k != "state")
    return (
        "Skills 历史 · "
        + label
        + (" · " + details if details else "")
        + "（非当前安全结论）"
    )
