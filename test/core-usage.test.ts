import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRegistry } from "../src/commands/index.ts";
import { loadUsageScores, recordCommandUsage, usageScore } from "../src/core/usage.ts";
import { workbenchSuggestions } from "../src/workbench/candidates.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-usage-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("usageScore applies 7-day half-life decay with 0.1 floor", () => {
  const now = 1_700_000_000_000;
  const day = 1000 * 60 * 60 * 24;
  expect(usageScore(4, now, now)).toBeCloseTo(4, 5);
  expect(usageScore(4, now - 7 * day, now)).toBeCloseTo(2, 5);
  expect(usageScore(4, now - 14 * day, now)).toBeCloseTo(1, 5);
  expect(usageScore(10, now - 365 * day, now)).toBeCloseTo(1, 5); // 0.1 floor
});

test("loadUsageScores never creates missing DB and records/loads normalized commands with 60s debounce", () => {
  const dir = tmp();
  const dbPath = join(dir, "devkit.db");

  expect(loadUsageScores(dbPath).size).toBe(0);
  expect(existsSync(dbPath)).toBe(false);

  const t0 = 1_700_000_000_000;
  expect(recordCommandUsage(dbPath, "/git status", { now: t0 })).toBe(true);
  // Within 60s debounce -> skipped
  expect(recordCommandUsage(dbPath, "/git status", { now: t0 + 10_000 })).toBe(false);
  // After 60s -> recorded
  expect(recordCommandUsage(dbPath, "/git status", { now: t0 + 61_000 })).toBe(true);

  const scores = loadUsageScores(dbPath, t0 + 61_000);
  expect(scores.get("/git status")).toBeCloseTo(2, 3);

  // workbenchSuggestions puts high-usage commands first
  const reg = buildRegistry();
  const [, matches] = workbenchSuggestions(reg, [], "/", scores);
  expect([...matches.keys()][0]).toBe("/git status");
});
