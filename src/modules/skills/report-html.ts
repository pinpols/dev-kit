/**
 * Static, dependency-free HTML report. Kept separate from Markdown/CSV writing
 * so each report format can evolve independently.
 */
import { type AuditRun, Completeness, type SkillAudit } from "./models.ts";
import {
  agentsOf,
  COMPLETENESS_ICON,
  e,
  engineStatus,
  engineTokens,
  evidenceLinks,
  exitOrNA,
  get,
  RISK_ICON,
  type Row,
  rel,
  reviewLabel,
  reviewTokens,
  s,
  sortedEntries,
  suggestions,
  VERDICT_ICON,
  warnings,
} from "./report-helpers.ts";

export function renderHtmlReport(
  run: AuditRun,
  runDir: string,
  skills: SkillAudit[],
  riskFindings: Row[],
  advisories: Row[],
  suppressed: Row[],
): string {
  const counts = run.riskCounts;
  let incompleteEngines = 0;
  for (const skill of skills) {
    for (const engine of Object.values(skill.engines)) {
      if (engine.completeness !== Completeness.COMPLETE) incompleteEngines++;
    }
  }
  const cards: [string, string | number][] = run.inventory_only
    ? [
        ["盘点 Skills", skills.length],
        ["扫描状态", "未运行扫描器"],
        ["缓存命中", run.cache_hits],
      ]
    : [
        ["CRITICAL", counts.CRITICAL ?? 0],
        ["HIGH", counts.HIGH ?? 0],
        ["MEDIUM", counts.MEDIUM ?? 0],
        ["LOW", counts.LOW ?? 0],
        ["提示 INFO", run.advisoryCount],
        ["审计完整", `${run.completeCount}/${skills.length}`],
        ["未完成引擎", incompleteEngines],
        ["待复核", run.reviewCount],
        ["缓存命中", run.cache_hits],
      ];
  const cardHtml = cards
    .map(
      ([label, value]) =>
        `<div class="card"><span>${e(label)}</span><strong>${e(String(value))}</strong></div>`,
    )
    .join("");

  const skillRows: string[] = [];
  for (const skill of skills) {
    let riskCell: string;
    let completenessCell: string;
    let verdictCell: string;
    let divergenceCell: string;
    let advisoryCell: string;
    let reviewCell: string;
    let riskToken: string;
    if (run.inventory_only) {
      riskCell = "— 未扫描";
      completenessCell = "— 未运行";
      verdictCell = "仅盘点";
      divergenceCell = "—";
      advisoryCell = "—";
      reviewCell = "—";
      riskToken = "UNSCANNED";
    } else {
      riskCell =
        `${RISK_ICON[skill.riskLevel] ?? ""} ${e(skill.riskLevel)}` +
        `<br><small>最高单条 ${e(skill.findingMaxSeverity)}</small>`;
      completenessCell = `${COMPLETENESS_ICON[skill.completeness] ?? ""} ${e(skill.completeness)}`;
      verdictCell = `${VERDICT_ICON[skill.verdict] ?? ""} ${e(skill.verdict)}`;
      divergenceCell = skill.divergent ? "是" : "否";
      advisoryCell = String(skill.advisoryCount);
      reviewCell = `${e(reviewLabel(skill))}<br><small>${skill.unreviewedCount} 条未复核</small>`;
      riskToken = skill.riskLevel;
    }
    skillRows.push(
      "<tr " +
        `data-risk="${e(riskToken)}" ` +
        `data-completeness="${e(skill.completeness)}" ` +
        `data-review="${skill.reviewRequired ? "yes" : "no"}" ` +
        `data-review-status="${e(reviewTokens(skill))}" ` +
        `data-engine="${e(engineTokens(skill))}" ` +
        `data-source="${e(skill.source.status)}" ` +
        `data-text="${e(`${skill.name} ${skill.agents.join(" ")}`.toLowerCase())}">` +
        `<td><strong>${e(skill.name)}</strong><br><small>${e(skill.path)}</small></td>` +
        `<td>${riskCell}</td>` +
        `<td>${completenessCell}</td>` +
        `<td>${verdictCell}</td>` +
        `<td>${e(engineStatus(skill))}</td>` +
        `<td>${divergenceCell}</td>` +
        `<td>${advisoryCell}</td>` +
        `<td>${reviewCell}</td>` +
        `<td>${e(agentsOf(skill))}</td>` +
        `<td>${e(skill.source.status)}</td>` +
        `<td>${evidenceLinks(skill, runDir)}</td>` +
        "</tr>",
    );
  }

  const findingTable = (rows: Row[]): string => {
    if (!rows.length) return '<p class="empty">没有记录。</p>';
    const body = rows.map((row) => {
      const evidence = rel(s(row[12]), runDir);
      return (
        `<tr><td>${e(s(row[1]))}</td>` +
        `<td>${e(s(row[2]))}</td>` +
        `<td><code>${e(s(row[3]))}</code></td>` +
        `<td>${e(s(row[4]))}</td>` +
        `<td>${e(s(row[6]))}</td>` +
        `<td>${e(s(row[7]))}</td>` +
        `<td>${e(s(row[8]))}<br><small>${e(s(row[9]))}:${e(s(row[10]))}</small></td>` +
        `<td>${e(s(row[11]))}</td>` +
        `<td><a href="${e(evidence)}">原始 JSON</a></td></tr>`
      );
    });
    return (
      '<table class="findings"><thead><tr><th>Skill</th><th>引擎</th><th>规则</th>' +
      "<th>严重度</th><th>复核</th><th>类别</th><th>说明</th><th>影响 Agent</th><th>证据</th>" +
      `</tr></thead><tbody>${body.join("")}</tbody></table>`
    );
  };

  const suppressedHtml = suppressed.length
    ? "<table><thead><tr><th>Skill</th><th>引擎</th><th>规则</th>" +
      "<th>严重度</th><th>说明</th><th>证据</th></tr></thead><tbody>" +
      suppressed
        .map(
          (row) =>
            `<tr><td>${e(s(row[1]))}</td>` +
            `<td>${e(s(row[2]))}</td>` +
            `<td><code>${e(s(row[3]))}</code></td>` +
            `<td>${e(s(row[4]))}</td>` +
            `<td>${e(s(row[5]))}</td>` +
            `<td><a href="${e(rel(s(row[8]), runDir))}">原始 JSON</a></td></tr>`,
        )
        .join("") +
      "</tbody></table>"
    : '<p class="empty">没有被引擎策略抑制的发现。</p>';

  const coverageRows = run.coverage
    .map(
      (row) =>
        `<tr><td>${e(s(get(row, "agent", "")))}</td>` +
        `<td>${e(s(get(row, "path", "")))}</td>` +
        `<td>${e(s(get(row, "status", "")))}</td>` +
        `<td>${s(get(row, "skills", 0))}</td>` +
        `<td>${e(warnings(row, "; ") || "无")}</td></tr>`,
    )
    .join("");

  const engineCoverageRows = skills
    .flatMap((skill) => Object.values(skill.engines).map((engine) => ({ skill, engine })))
    .map(
      ({ skill, engine }) =>
        `<tr><td>${e(skill.name)}</td>` +
        `<td>${e(engine.engine)}</td>` +
        `<td>${e(engine.status)}</td>` +
        `<td>${e(engine.completeness)}</td>` +
        `<td>${e(exitOrNA(engine))}</td>` +
        `<td>${engine.elapsed_ms}ms</td>` +
        `<td>${engine.cache_hit ? "命中" : "否"}</td>` +
        `<td>${e(engine.completeness_detail || engine.error || "无")}</td></tr>`,
    )
    .join("");

  const evidenceRows = skills
    .flatMap((skill) => Object.values(skill.engines).map((engine) => ({ skill, engine })))
    .map(
      ({ skill, engine }) =>
        `<tr><td>${e(skill.name)}</td>` +
        `<td>${e(engine.engine)}</td>` +
        `<td>${e(engine.engine_version)}</td>` +
        `<td>${e(exitOrNA(engine))}</td>` +
        `<td>${engine.elapsed_ms}ms</td>` +
        `<td>${engine.cache_hit ? "命中" : "否"}</td>` +
        `<td><a href="${e(rel(engine.evidence_path, runDir))}">JSON</a></td>` +
        `<td><code>${e(engine.evidence_sha256)}</code></td></tr>`,
    )
    .join("");

  const suggestionItems =
    suggestions(skills)
      .map((item) => `<li>${e(item)}</li>`)
      .join("") || "<li>无需立即处置。</li>";

  const noticeHtml = run.inventory_only
    ? "仅盘点：未调用扫描器，本报告不含风险或复核结论。风险等级是检查结果，不是恶意判定；禁止依据本报告自动删除 Skills。"
    : "风险等级是检查结果，不是恶意判定。未报告风险不代表安全；审计不完整不得当作通过。INFO 仅作提示，不计入风险。禁止依据本报告自动删除 Skills。";

  const title = `DevKit Skills 安全审计 · ${run.run_id}`;
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title>
<style>
:root{--fg:#172332;--muted:#586474;--line:#d8dee8;--bg:#fff;--card:#f6f8fb;--accent:#145c9e;--warn:#8a5a00;--bad:#a4232b;--ok:#1d6b3a}
@media (prefers-color-scheme:dark){:root{--fg:#e8edf4;--muted:#a9b4c2;--line:#39424f;--bg:#11161d;--card:#1a222c;--accent:#7ab8ff;--warn:#f0c36a;--bad:#ff8790;--ok:#7ddba0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1180px;margin:0 auto;padding:36px 22px 64px}h1{font-size:28px;letter-spacing:-.02em;margin:0 0 6px}h2{font-size:19px;margin:34px 0 12px}small,.muted{color:var(--muted)}a{color:var(--accent)}
.meta{display:flex;flex-wrap:wrap;gap:8px 22px;color:var(--muted);font-size:13px;margin:10px 0 18px}
.notice{border-left:3px solid var(--warn);background:var(--card);padding:10px 14px;margin:16px 0;color:var(--fg)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px} .card span{display:block;color:var(--muted);font-size:12px} .card strong{font-size:22px}
.filters{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}input,select{font:inherit;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);max-width:100%}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{color:var(--muted);font-weight:600;background:var(--card)}
code{font-size:12px} .empty{color:var(--muted)} .scroll{overflow:auto;border:1px solid var(--line);border-radius:8px}
footer{margin-top:40px;color:var(--muted);font-size:12px} @media print{.filters{display:none}body{background:#fff;color:#000}a{color:#000}}
</style>
<main>
<h1>DevKit · Skills 安全审计</h1>
<div class="meta"><span>运行 ${e(run.run_id)}</span><span>${e(run.started_at)}</span><span>${e(run.finished_at || "未完成")}</span><span>${e(run.scope)}</span></div>
<div class="notice">${e(noticeHtml)}</div>
<div class="cards">${cardHtml}</div>
<p class="muted">引擎：${e(
    sortedEntries(run.engine_versions)
      .map(([k, v]) => `${k} ${v}`)
      .join("；"),
  )} · 缓存 ${run.cache_enabled ? "开启" : "关闭"}</p>
<h2>Skills 总览</h2>
<div class="filters">
<label>搜索 <input id="q" type="search" placeholder="Skill 或 Agent"></label>
<label>风险 <select id="risk"><option value="">全部</option><option>CRITICAL</option><option>HIGH</option><option>MEDIUM</option><option>LOW</option><option>NONE</option><option>UNKNOWN</option><option value="UNSCANNED">未扫描（仅盘点）</option></select></label>
<label>完整性 <select id="completeness"><option value="">全部</option><option>COMPLETE</option><option>PARTIAL</option><option>FAILED</option><option>NOT_RUN</option></select></label>
<label>复核 <select id="review"><option value="">全部</option><option value="yes">需复核</option><option value="no">否</option></select></label>
<label>复核状态 <select id="review-status"><option value="">全部</option><option>UNREVIEWED</option><option>ACKNOWLEDGED</option><option>CONFIRMED_RISK</option><option>FALSE_POSITIVE</option><option>ACCEPTED_RISK</option><option>MITIGATED</option><option>NONE</option></select></label>
<label>引擎状态 <select id="engine-status"><option value="">全部</option><option>OK</option><option>PARTIAL</option><option>TIMEOUT</option><option>EXIT_ERROR</option><option>CONFIG_ERROR</option><option>PARSE_ERROR</option><option>SCHEMA_MISMATCH</option><option>MISSING_ENGINE</option><option>SKIPPED</option><option>INTERRUPTED</option><option>NOT_RUN</option></select></label>
<label>来源 <select id="source"><option value="">全部</option><option>VERIFIED_LOCAL</option><option>ADVISORY</option><option>SUSPICIOUS</option><option>BROKEN</option><option>UNKNOWN</option></select></label>
</div>
<div class="scroll"><table id="skills"><thead><tr><th>Skill</th><th>风险</th><th>完整性</th><th>结论</th><th>引擎状态</th><th>分歧</th><th>INFO</th><th>复核</th><th>影响 Agent</th><th>来源</th><th>证据</th></tr></thead><tbody>${skillRows.join("")}</tbody></table></div>
<h2>风险发现</h2>
${findingTable(riskFindings)}
<h2>提示与建议（INFO）</h2>
${findingTable(advisories)}
<h2>被策略抑制（仍记录，不计入风险）</h2>
${suppressedHtml}
<h2>目录覆盖</h2>
<div class="scroll"><table><thead><tr><th>Agent</th><th>路径</th><th>状态</th><th>Skills</th><th>警告</th></tr></thead><tbody>${coverageRows}</tbody></table></div>
<h3>引擎执行覆盖</h3>
<div class="scroll"><table><thead><tr><th>Skill</th><th>引擎</th><th>状态</th><th>完整性</th><th>退出码</th><th>耗时</th><th>缓存</th><th>失败/降级原因</th></tr></thead><tbody>${engineCoverageRows}</tbody></table></div>
<h2>证据附件</h2>
<div class="scroll"><table><thead><tr><th>Skill</th><th>引擎</th><th>版本</th><th>退出码</th><th>耗时</th><th>缓存</th><th>原始 JSON</th><th>SHA-256</th></tr></thead><tbody>${evidenceRows}</tbody></table></div>
<h2>处置建议</h2><ul>${suggestionItems}</ul>
<h2>已知限制</h2>
<ul><li>静态/规则分析不等于完整语义审计；NVIDIA 使用 <code>--no-llm</code>。</li><li>来源校验未验证发布者签名或网络信誉。</li><li>插件、Hooks、MCP 与运行时行为未完整审计。</li><li>原始 JSON 可能含本地路径，请按敏感数据处理。</li></ul>
<footer>Markdown <a href="summary.md">summary.md</a> · CSV <a href="results.csv">results</a> / <a href="findings.csv">findings</a> / <a href="coverage.csv">coverage</a> / <a href="impact.csv">impact</a> / <a href="reviews.csv">reviews</a> / <a href="suppressed.csv">suppressed</a> / <a href="evidence.csv">evidence</a></footer>
</main>
<script>
(function(){
  const q=document.getElementById('q'), risk=document.getElementById('risk'),
    comp=document.getElementById('completeness'), rev=document.getElementById('review'),
    revStatus=document.getElementById('review-status'),
    engineStatus=document.getElementById('engine-status'),
    src=document.getElementById('source');
  const rows=[...document.querySelectorAll('#skills tbody tr')];
  function has(value, list){ return !value || list.split(',').includes(value); }
  function apply(){
    const text=(q.value||'').toLowerCase();
    for(const row of rows){
      const okText=!text||row.dataset.text.includes(text);
      const okRisk=!risk.value||row.dataset.risk===risk.value;
      const okComp=!comp.value||row.dataset.completeness===comp.value;
      const okRev=!rev.value||row.dataset.review===rev.value;
      const okRevStatus=has(revStatus.value, row.dataset.reviewStatus||'');
      const okEngine=has(engineStatus.value, row.dataset.engine||'');
      const okSrc=!src.value||row.dataset.source===src.value;
      row.hidden=!(okText&&okRisk&&okComp&&okRev&&okRevStatus&&okEngine&&okSrc);
    }
  }
  for(const el of [q,risk,comp,rev,revStatus,engineStatus,src]) el.addEventListener('input',apply);
})();
</script>
</html>
`;
}
