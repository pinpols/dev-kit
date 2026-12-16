/**
 * Replays the frozen behavioural-contract corpus (test/fixtures/golden/corpus.json)
 * against the TypeScript CLI. The corpus was frozen from Python V1.4 and now guards
 * CLI output drift; update it only when intentionally accepting a behaviour change.
 */
import { expect, test } from "bun:test";
import {
  ARGV_OVERRIDE,
  ENV_EXIT,
  LOOSE,
  normalizeGolden,
  ORDER,
  runGoldenCase,
  setupGoldenHome,
  shape,
} from "../scripts/golden-cases.ts";
import { isWindows } from "../src/core/platform.ts";
import corpus from "./fixtures/golden/corpus.json";

const PORTED = new Set(ORDER);
// Cases whose byte-for-byte text differs on Windows by design (Windows adds an
// ACL advisory to skill source assessment and SQLite file byte counts can vary).
const WINDOWS_LOOSE = new Set([
  "scan_inventory_json",
  "scan_inventory_db",
  "storage_status",
  "status_json",
]);
const home = setupGoldenHome();
// Cases are order-dependent (the database is created by an earlier case).
const results: Record<string, { exit: number; stdout: string; stderr: string }> = {};
test("replay corpus", async () => {
  const ran: string[] = [];
  const cases = corpus.cases as Record<string, any>;
  expect([...ORDER].sort()).toEqual(Object.keys(cases).sort());
  for (const name of ORDER) {
    const c = cases[name];
    const argv: string[] = (ARGV_OVERRIDE[name] ?? (c.argv as string[])).map((a) =>
      a.replaceAll("{H}", home),
    );
    const r = await runGoldenCase(argv, home);
    results[name] = r;
    if (!PORTED.has(name)) continue;
    ran.push(name);
    if (c.mode === "shape") {
      if (!ENV_EXIT.has(name)) expect(Math.min(r.exit, 1), name).toBe(c.exit_class);
      let out: unknown = "not-json";
      try {
        out = shape(JSON.parse(r.stdout));
      } catch {}
      expect(out, name).toEqual(c.stdout_shape);
    } else if (LOOSE.has(name) || (isWindows() && WINDOWS_LOOSE.has(name))) {
      expect(r.exit, name).toBe(c.exit);
    } else {
      expect(r.exit, name).toBe(c.exit);
      expect(normalizeGolden(r.stdout, home), name).toBe(c.stdout);
      expect(normalizeGolden(r.stderr, home), name).toBe(c.stderr);
    }
  }
  expect(ran.length).toBeGreaterThan(0);
}, 120_000);
