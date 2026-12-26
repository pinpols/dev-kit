/**
 * Markdown, HTML and CSV reports plus the evidence-ready run directory.
 *
 * Port of devkit/modules/skills/report.py. Pure file output: no terminal I/O.
 * Raw scanner JSON lives under `artifacts/raw` and is referenced by hash; it is
 * never rendered as HTML.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expandUser } from "../../core/config.ts";
import { ALL_REPORT_FORMATS, primaryReportFile, type ReportFormat } from "../../core/report.ts";
import { stampLocal } from "../../core/time.ts";
import { type AuditRun, Disposition } from "./models.ts";
import { writeCsvReports } from "./report-csv.ts";
import { findingRows, sortedSkills, suppressedRows } from "./report-helpers.ts";
import { renderHtmlReport } from "./report-html.ts";
import { renderMarkdownReport } from "./report-markdown.ts";

export {
  COMPLETENESS_ICON,
  csvEscape,
  mdEscape,
  REVIEW_LABEL,
  RISK_ICON,
  VERDICT_ICON,
} from "./report-helpers.ts";

export function createRunDir(base: string, opts: { module?: string } = {}): string {
  const module = opts.module ?? "skills";
  const root = expandUser(base);
  mkdirSync(root, { recursive: true });
  const stamp = stampLocal(new Date());
  let candidate = "";
  for (let i = 0; i < 20; i++) {
    const path = join(root, `devkit-${module}-${stamp}-${randomBytes(2).toString("hex")}`);
    try {
      mkdirSync(path, { mode: 0o700 });
      candidate = path;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
  }
  if (!candidate) throw new Error("could not create a unique report directory");
  mkdirSync(join(candidate, "artifacts", "raw"), { recursive: true });
  mkdirSync(join(candidate, "artifacts", "meta"), { recursive: true });
  mkdirSync(join(candidate, "logs"), { recursive: true });
  return candidate;
}

/** Atomic UTF-8 write (temp file + rename), final mode 0600. */
function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
    chmodSync(path, 0o600);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw err;
  }
}

export function writeReports(
  run: AuditRun,
  runDir: string,
  formats: readonly ReportFormat[] = ALL_REPORT_FORMATS,
): string {
  const want = new Set<ReportFormat>(formats.length ? formats : ALL_REPORT_FORMATS);
  write(join(runDir, "artifacts", "audit.json"), JSON.stringify(run.toDict(), null, 2));

  const skills = sortedSkills(run);
  const findings = findingRows(run);
  const riskFindings = findings.filter((r) => r[5] === Disposition.RISK);
  const advisories = findings.filter((r) => r[5] === Disposition.ADVISORY);
  const suppressed = suppressedRows(run);

  if (want.has("csv")) {
    writeCsvReports(run, runDir, skills, findings, suppressed, write);
  }
  if (want.has("md")) {
    write(
      join(runDir, "summary.md"),
      renderMarkdownReport(run, runDir, skills, riskFindings, advisories, suppressed),
    );
  }
  if (want.has("html")) {
    write(
      join(runDir, "index.html"),
      renderHtmlReport(run, runDir, skills, riskFindings, advisories, suppressed),
    );
  }
  run.report_path = primaryReportFile(runDir, [...want]);
  return run.report_path;
}
