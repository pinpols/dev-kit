-- V1.4 Skills security audit storage.
-- Only tables needed by the current Skills audit are created.

CREATE TABLE IF NOT EXISTS skill_assets (
    asset_id TEXT PRIMARY KEY,
    canonical_path TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    content_hash TEXT,
    fingerprint_status TEXT NOT NULL,
    source_status TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS skill_assets_content_hash ON skill_assets(content_hash);

CREATE TABLE IF NOT EXISTS skill_sources (
    asset_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    alias_path TEXT NOT NULL,
    category TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (asset_id, agent, alias_path),
    FOREIGN KEY (asset_id) REFERENCES skill_assets(asset_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS scan_tasks (
    run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    engine TEXT NOT NULL,
    status TEXT NOT NULL,
    risk_level TEXT NOT NULL,
    completeness TEXT NOT NULL,
    elapsed_ms INTEGER,
    cache_hit INTEGER NOT NULL DEFAULT 0,
    exit_code INTEGER,
    result_path TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, task_id)
);
CREATE INDEX IF NOT EXISTS scan_tasks_asset_engine ON scan_tasks(asset_id, engine, created_at);

CREATE TABLE IF NOT EXISTS scan_cache (
    cache_key TEXT PRIMARY KEY,
    engine TEXT NOT NULL,
    engine_version TEXT NOT NULL,
    rules_fingerprint TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    context_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    completeness TEXT NOT NULL,
    evidence_path TEXT,
    evidence_sha256 TEXT,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scan_cache_expires ON scan_cache(expires_at);

CREATE TABLE IF NOT EXISTS skill_findings (
    run_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    engine TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    finding_fingerprint TEXT NOT NULL,
    severity TEXT NOT NULL,
    disposition TEXT NOT NULL,
    review_status TEXT NOT NULL,
    title TEXT NOT NULL,
    file TEXT NOT NULL,
    line INTEGER,
    content_hash TEXT,
    engine_version TEXT NOT NULL,
    rules_fingerprint TEXT NOT NULL,
    evidence_path TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, finding_fingerprint)
);
CREATE INDEX IF NOT EXISTS skill_findings_fingerprint
    ON skill_findings(finding_fingerprint, created_at);

CREATE TABLE IF NOT EXISTS skill_reviews (
    review_id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    engine TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    finding_fingerprint TEXT NOT NULL,
    status TEXT NOT NULL,
    reviewer TEXT NOT NULL,
    note TEXT NOT NULL,
    engine_version TEXT NOT NULL,
    rules_fingerprint TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT
);
CREATE INDEX IF NOT EXISTS skill_reviews_fingerprint
    ON skill_reviews(finding_fingerprint, created_at);

CREATE TABLE IF NOT EXISTS review_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    review_id TEXT NOT NULL,
    action TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS isolation_records (
    isolation_id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    original_path TEXT NOT NULL,
    real_path TEXT NOT NULL,
    quarantine_path TEXT NOT NULL,
    content_hash TEXT,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    operator TEXT NOT NULL,
    manifest_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS isolation_records_status ON isolation_records(status, created_at);
