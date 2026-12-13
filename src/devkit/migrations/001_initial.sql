-- Proposed W0 baseline; not applied automatically by the starter.
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT NOT NULL);
CREATE TABLE runs (run_id TEXT PRIMARY KEY, module TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, report_path TEXT, summary_json TEXT);
CREATE INDEX runs_module_started ON runs(module, started_at);
