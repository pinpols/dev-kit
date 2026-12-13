/** Dependency-free MD/HTML/CSV report for read-only checks (only sanitized rows). */
import { chmodSync, mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "./fs.ts";
import { redactSecrets } from "./redact.ts";
import type { Check } from "./status.ts";
import { isoLocal, stampLocal } from "./time.ts";

export const escapeHtml = (v: string): string =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");

export function md(value: string): string {
  return escapeHtml(value.replaceAll("\n", " ").replaceAll("\r", " "))
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("`", "\\`")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
}

/** Neutralize spreadsheet formulas. */
export function cell(value: string): string {
  return /^\s*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
}

export function csvLine(fields: string[]): string {
  return `${fields
    .map((f) => (/[",\r\n]/.test(f) ? `"${f.replaceAll('"', '""')}"` : f))
    .join(",")}\r\n`;
}

export type ReportFormat = "md" | "html" | "csv";
export const ALL_REPORT_FORMATS: readonly ReportFormat[] = ["md", "html", "csv"];

/**
 * Global report output policy:
 *   - Default: write NO report files to disk (`[]`).
 *   - `--report-format <md|html|csv>` (repeatable): write ONLY requested format(s).
 *   - `--report` (or explicit `--output-dir` / `--open` on skills scan): write all 3.
 */
export function resolveReportFormats(opts: {
  report?: boolean;
  reportFormats?: readonly string[];
  explicitOutput?: boolean;
  open?: boolean;
}): ReportFormat[] {
  const chosen = (opts.reportFormats ?? []).filter(
    (f): f is ReportFormat => f === "md" || f === "html" || f === "csv",
  );
  if (chosen.length > 0) return [...new Set(chosen)];
  if (opts.report || opts.open || opts.explicitOutput) return [...ALL_REPORT_FORMATS];
  return [];
}

export function primaryReportFile(dir: string, formats: readonly ReportFormat[]): string {
  if (formats.includes("html")) return join(dir, "index.html");
  if (formats.includes("md")) return join(dir, "summary.md");
  return join(dir, "results.csv");
}

export function writeReport(
  rows: Check[],
  base: string,
  opts: { module?: string; formats?: readonly ReportFormat[] } = {},
): string {
  const module = opts.module ?? "doctor";
  const formats = opts.formats?.length ? opts.formats : ALL_REPORT_FORMATS;
  if (!/^[A-Za-z]+$/.test(module)) throw new Error("invalid module");
  mkdirSync(base, { recursive: true });
  const now = new Date();
  const safeRows: Check[] = rows.map((r) => ({
    ...r,
    name: redactSecrets(r.name),
    detail: redactSecrets(r.detail),
  }));
  const target = mkdtempSync(join(base, `devkit-${module}-${stampLocal(now)}-`));
  chmodSync(target, 0o700);
  if (formats.includes("csv")) {
    const csv =
      "\ufeff" +
      csvLine(["name", "status", "detail"]) +
      safeRows.map((r) => csvLine([cell(r.name), cell(r.status), cell(r.detail)])).join("");
    atomicWriteFile(join(target, "results.csv"), csv, { mode: 0o600 });
  }
  const stamp = isoLocal(now);
  if (formats.includes("md")) {
    const text =
      `# DevKit ${module} 环境检查\n\n${stamp}\n\n只覆盖所列检查项，未检查不代表安全。\n\n| 检查项 | 状态 | 详情 |\n|---|---|---|\n` +
      safeRows.map((r) => `| ${md(r.name)} | ${md(r.status)} | ${md(r.detail)} |\n`).join("");
    atomicWriteFile(join(target, "summary.md"), text, { mode: 0o600 });
  }
  if (formats.includes("html")) {
    const e = escapeHtml;
    const body = safeRows
      .map((r) => `<tr><td>${e(r.name)}</td><td>${e(r.status)}</td><td>${e(r.detail)}</td></tr>`)
      .join("");
    const title = `DevKit ${module} 环境检查`;
    const navLinks: string[] = [];
    if (formats.includes("md")) navLinks.push('<a href="summary.md">Markdown</a>');
    if (formats.includes("csv")) navLinks.push('<a href="results.csv">CSV</a>');
    const nav = navLinks.length ? `<nav>${navLinks.join(" · ")}</nav>` : "";
    const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>html{color-scheme:light dark}body{font:15px/1.65 system-ui,sans-serif;max-width:1000px;margin:48px auto;padding:0 24px}h1{font-size:28px;letter-spacing:-.03em}small{opacity:.7}table{border-collapse:collapse;width:100%;margin-top:20px}td,th{text-align:left;padding:12px;border-bottom:1px solid #8885;overflow-wrap:anywhere}th{background:#8881}a{color:inherit}input{font:inherit;padding:8px;max-width:100%}@media print{input,nav{display:none}body{margin:0}}</style><h1>DevKit · ${module} 环境检查</h1><small>${e(stamp)}</small><p>只覆盖所列检查项，未检查不代表安全。</p>${nav}<p><label>搜索 <input id="q" type="search"></label></p><table><thead><tr><th>检查项</th><th>状态</th><th>详情</th></tr></thead><tbody>${body}</tbody></table><script>document.getElementById('q').addEventListener('input',function(){for(const r of document.querySelectorAll('tbody tr'))r.hidden=!r.textContent.toLowerCase().includes(this.value.toLowerCase())})</script></html>`;
    atomicWriteFile(join(target, "index.html"), page, { mode: 0o600 });
  }
  return target;
}
