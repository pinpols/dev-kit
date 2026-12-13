/** Dependency-free MD/HTML/CSV report for read-only checks (only sanitized rows). */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

export function writeReport(rows: Check[], base: string, opts: { module?: string } = {}): string {
  const module = opts.module ?? "doctor";
  if (!/^[A-Za-z]+$/.test(module)) throw new Error("invalid module");
  mkdirSync(base, { recursive: true });
  const now = new Date();
  const target = mkdtempSync(join(base, `devkit-${module}-${stampLocal(now)}-`));
  chmodSync(target, 0o700);
  const csv =
    "\ufeff" +
    csvLine(["name", "status", "detail"]) +
    rows.map((r) => csvLine([cell(r.name), cell(r.status), cell(r.detail)])).join("");
  writeFileSync(join(target, "results.csv"), csv, "utf8");
  const stamp = isoLocal(now);
  const text =
    `# DevKit ${module} 环境检查\n\n${stamp}\n\n只覆盖所列检查项，未检查不代表安全。\n\n| 检查项 | 状态 | 详情 |\n|---|---|---|\n` +
    rows.map((r) => `| ${md(r.name)} | ${md(r.status)} | ${md(r.detail)} |\n`).join("");
  writeFileSync(join(target, "summary.md"), text, "utf8");
  const e = escapeHtml;
  const body = rows
    .map((r) => `<tr><td>${e(r.name)}</td><td>${e(r.status)}</td><td>${e(r.detail)}</td></tr>`)
    .join("");
  const title = `DevKit ${module} 环境检查`;
  const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>html{color-scheme:light dark}body{font:15px/1.65 system-ui,sans-serif;max-width:1000px;margin:48px auto;padding:0 24px}h1{font-size:28px;letter-spacing:-.03em}small{opacity:.7}table{border-collapse:collapse;width:100%;margin-top:20px}td,th{text-align:left;padding:12px;border-bottom:1px solid #8885;overflow-wrap:anywhere}th{background:#8881}a{color:inherit}input{font:inherit;padding:8px;max-width:100%}@media print{input,nav{display:none}body{margin:0}}</style><h1>DevKit · ${module} 环境检查</h1><small>${e(stamp)}</small><p>只覆盖所列检查项，未检查不代表安全。</p><nav><a href="summary.md">Markdown</a> · <a href="results.csv">CSV</a></nav><p><label>搜索 <input id="q" type="search"></label></p><table><thead><tr><th>检查项</th><th>状态</th><th>详情</th></tr></thead><tbody>${body}</tbody></table><script>document.getElementById('q').addEventListener('input',function(){for(const r of document.querySelectorAll('tbody tr'))r.hidden=!r.textContent.toLowerCase().includes(this.value.toLowerCase())})</script></html>`;
  writeFileSync(join(target, "index.html"), page, "utf8");
  return target;
}
