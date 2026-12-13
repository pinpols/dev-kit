-- V3: Privacy-safe command usage tracking for workbench ranking.
-- Stores ONLY normalized command IDs (e.g. "/skills scan"), never arguments or secrets.
CREATE TABLE IF NOT EXISTS command_usage (
  command_id TEXT PRIMARY KEY,
  usage_count INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL
);
