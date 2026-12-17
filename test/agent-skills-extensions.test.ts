import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractMcpServers } from "../src/adapters/mcp.ts";
import { Database } from "../src/core/db.ts";
import { estimateTokens, inspectAgentContext } from "../src/modules/agent/context.ts";
import { buildAgentSnapshot, inspectAgentDrift } from "../src/modules/agent/drift.ts";
import { diffSkillRuns, formatSkillsDiffText } from "../src/modules/skills/diff.ts";
import { verifySkillsRemediation } from "../src/modules/skills/verify.ts";

const dirs: string[] = [];
function tmp(prefix = "devkit-ext1-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("Direction 1: AI Agent deep governance", () => {
  test("extractMcpServers flags unpinned npx/uvx runners and allows pinned versions", () => {
    const entries = extractMcpServers(
      "Claude Code",
      "/tmp/claude.json",
      {
        mcpServers: {
          unpinned: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] },
          pinned: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem@1.2.3"] },
          uvxUnpinned: { command: "uvx", args: ["mcp-server-git"] },
          uvxPinned: { command: "uvx", args: ["mcp-server-git==0.4.0"] },
        },
      },
      { checkCommand: () => true },
    );
    const byName = new Map(entries.map((e) => [e.name, e]));
    expect(byName.get("unpinned")?.unpinnedRunner).toContain("npx");
    expect(byName.get("pinned")?.unpinnedRunner).toBeUndefined();
    expect(byName.get("uvxUnpinned")?.unpinnedRunner).toContain("uvx");
    expect(byName.get("uvxPinned")?.unpinnedRunner).toBeUndefined();
  });

  test("inspectAgentContext measures instruction & skills footprint and flags bloat", () => {
    const home = tmp();
    mkdirSync(join(home, ".claude", "skills", "demo"), { recursive: true });
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "a".repeat(40 * 1024));
    writeFileSync(join(home, ".claude", "skills", "demo", "SKILL.md"), "# Demo\n");

    const checks = inspectAgentContext(home);
    const claude = checks.find((c) => c.name === "Claude Code");
    expect(claude?.status).toBe("WARN");
    expect(claude?.detail).toContain("Skills 1 项");
    expect(estimateTokens(350)).toBe(100);
  });

  test("inspectAgentDrift detects added/changed MCP servers relative to baseline", () => {
    const home = tmp();
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { fs: { command: "node", args: ["a.js"] } } }),
    );
    const baseline = buildAgentSnapshot(home);
    const baselinePath = join(home, "baseline.json");
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2));

    // Unchanged -> OK
    const clean = inspectAgentDrift({ baseline: baselinePath }, home);
    expect(clean[0]?.status).toBe("OK");

    // Add a new server -> WARN
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          fs: { command: "node", args: ["a.js"] },
          extra: { url: "https://example.com/mcp" },
        },
      }),
    );
    const drifted = inspectAgentDrift({ baseline: baselinePath }, home);
    expect(drifted.some((c) => c.status === "WARN" && c.name.includes("extra"))).toBe(true);
  });

  test("diffSkillRuns compares two runs and detects added/resolved findings and risk changes", () => {
    const dir = tmp();
    const dbPath = join(dir, "audit.db");
    const db = new Database(dbPath).open();
    try {
      db.run(
        `INSERT INTO scan_tasks (run_id, task_id, asset_id, engine, status, risk_level, completeness, created_at)
         VALUES ('run-1', 't1', 'asset-a', 'cisco', 'SUCCESS', 'LOW', 'COMPLETE', '2026-12-15T00:00:00Z'),
                ('run-2', 't2', 'asset-a', 'cisco', 'SUCCESS', 'HIGH', 'COMPLETE', '2026-12-16T00:00:00Z')`,
      );
      db.run(
        `INSERT INTO skill_findings (run_id, asset_id, engine, rule_id, finding_fingerprint, severity, disposition, review_status, title, file, line, engine_version, rules_fingerprint, evidence_path, raw_json, created_at)
         VALUES ('run-1', 'asset-a', 'cisco', 'R1', 'fp-1', 'LOW', 'RAW', 'UNREVIEWED', 'Old', 'SKILL.md', 1, '1.0', 'rf', '/tmp/e', '{}', '2026-12-15T00:00:00Z'),
                ('run-2', 'asset-a', 'cisco', 'R2', 'fp-2', 'HIGH', 'RAW', 'UNREVIEWED', 'New', 'SKILL.md', 9, '1.0', 'rf', '/tmp/e', '{}', '2026-12-16T00:00:00Z')`,
      );
    } finally {
      db.close();
    }

    const diff = diffSkillRuns(dbPath);
    expect(diff.from_run_id).toBe("run-1");
    expect(diff.to_run_id).toBe("run-2");
    expect(diff.added_findings.map((f) => f.rule_id)).toEqual(["R2"]);
    expect(diff.resolved_findings.map((f) => f.rule_id)).toEqual(["R1"]);
    expect(diff.risk_changes).toEqual([{ asset_id: "asset-a", from: "LOW", to: "HIGH" }]);
    expect(diff.exitCode).toBe(1);
    expect(formatSkillsDiffText(diff)).toContain("R2");
  });

  test("diffSkillRuns does not flag a clean new asset (ABSENT -> NO_RISK_REPORTED) as escalation", () => {
    const dir = tmp();
    const dbPath = join(dir, "clean-diff.db");
    const db = new Database(dbPath).open();
    try {
      db.run(
        `INSERT INTO scan_tasks (run_id, task_id, asset_id, engine, status, risk_level, completeness, created_at)
         VALUES ('r1', 't1', 'asset-a', 'cisco', 'SUCCESS', 'NO_RISK_REPORTED', 'COMPLETE', '2026-12-15T00:00:00Z'),
                ('r2', 't2', 'asset-a', 'cisco', 'SUCCESS', 'NO_RISK_REPORTED', 'COMPLETE', '2026-12-16T00:00:00Z'),
                ('r2', 't3', 'asset-b', 'cisco', 'SUCCESS', 'NO_RISK_REPORTED', 'COMPLETE', '2026-12-16T00:00:00Z')`,
      );
    } finally {
      db.close();
    }
    const diff = diffSkillRuns(dbPath);
    expect(diff.exitCode).toBe(0);
    expect(diff.risk_changes).toEqual([
      { asset_id: "asset-b", from: "ABSENT", to: "NO_RISK_REPORTED" },
    ]);
  });

  test("verifySkillsRemediation detects broken symlinks and missing isolation payloads", () => {
    const home = tmp();
    const claudeSkills = join(home, ".claude", "skills");
    mkdirSync(claudeSkills, { recursive: true });
    symlinkSync(join(home, "does-not-exist"), join(claudeSkills, "broken-skill"));

    const checks = verifySkillsRemediation({ home });
    expect(checks.some((c) => c.status === "WARN" && c.name.includes("broken-skill"))).toBe(true);
  });
});
