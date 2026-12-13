import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveReportFormats, writeReport } from "../src/core/report.ts";
import { check } from "../src/core/status.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-reppol-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("resolveReportFormats defaults to empty (no files) and respects --report / --report-format", () => {
  expect(resolveReportFormats({})).toEqual([]);
  expect(resolveReportFormats({ report: true })).toEqual(["md", "html", "csv"]);
  expect(resolveReportFormats({ reportFormats: ["md"] })).toEqual(["md"]);
  expect(resolveReportFormats({ reportFormats: ["csv", "html", "csv"] })).toEqual(["csv", "html"]);
});

test("writeReport emits only requested formats", () => {
  const base = tmp();
  const mdOnly = writeReport([check("bun", "OK", "available")], base, {
    module: "doctor",
    formats: ["md"],
  });
  expect(readdirSync(mdOnly).sort()).toEqual(["summary.md"]);

  const htmlCsv = writeReport([check("bun", "OK", "available")], base, {
    module: "doctor",
    formats: ["html", "csv"],
  });
  expect(readdirSync(htmlCsv).sort()).toEqual(["index.html", "results.csv"]);
  expect(existsSync(join(htmlCsv, "summary.md"))).toBe(false);
});
