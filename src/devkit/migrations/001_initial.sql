-- W0 baseline: runs and migration ledger.
-- schema_migrations is created by devkit.core.db before this file runs.
CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    module TEXT NOT NULL,
    scope TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    report_path TEXT,
    summary_json TEXT
);
CREATE INDEX IF NOT EXISTS runs_module_started ON runs(module, started_at);
