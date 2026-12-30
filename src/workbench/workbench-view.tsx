/**
 * Presentational view for the inline workbench.
 *
 * Everything here is derived from props: no task manager, no dispatch, no
 * terminal writes. The state machine lives in ink-workbench.tsx; this split
 * keeps the render tree independently reviewable and lets the cat layout be
 * computed by `deriveCatStage` in mascot-view.ts.
 */
import { Box, Text } from "ink";
import { formatScanStages } from "../ui/scan-stage.ts";
import type { SessionReport } from "../ui/task-block.ts";
import { fitVisible, tildePath } from "../ui/theme.ts";
import { VERSION } from "../version.ts";
import {
  type CatHat,
  CatMascot,
  CatMiniFace,
  type CatMood,
  type CatStyle,
  parseCatHat,
  parseCatStyle,
} from "./cat-mascot.tsx";
import { ConfirmCard, type PendingConfirmation } from "./confirm-card.tsx";
import { deriveLayoutTier } from "./layout-tier.ts";
import { deriveCatStage } from "./mascot-view.ts";
import { formatElapsed, type TaskRecord } from "./tasks.ts";
import { PAGE_SIZE, QUICK_BAR_CMDS } from "./ui-constants.ts";

/**
 * Prints the one-off welcome banner above the interactive workbench. This is
 * plain stdout output (not Ink) so it scrolls away with the terminal history.
 */
/**
 * Formats the one-off welcome banner lines constrained to `termCols` using
 * `deriveLayoutTier()` so narrow terminals never wrap or overflow.
 */
export function formatWelcomeHeader(
  statusText: string | null,
  cwd: string,
  termCols = process.stdout.columns || 80,
): string {
  const white = (s: string) => `\x1b[1;38;2;248;250;252m${s}\x1b[0m`;
  const slate = (s: string) => `\x1b[38;2;148;163;184m${s}\x1b[0m`;
  const muted = (s: string) => `\x1b[38;2;100;116;139m${s}\x1b[0m`;
  const border = (s: string) => `\x1b[38;2;51;65;85m${s}\x1b[0m`;
  const sky = (s: string) => `\x1b[1;38;2;56;189;248m${s}\x1b[0m`;
  const indigo = (s: string) => `\x1b[1;38;2;129;140;248m${s}\x1b[0m`;

  const layout = deriveLayoutTier(termCols);
  const maxW = Math.max(30, termCols - 2);
  const barW = Math.min(68, Math.max(24, termCols - 6));
  const titleLine = layout.showDescriptions
    ? `  ${sky("╭──╮")}  ${white("DevKit")} ${slate(`v${VERSION}`)}  ${muted("·")}  ${slate("多 Agent 安全与开发工作站中控台")}`
    : `  ${sky("╭──╮")}  ${white("DevKit")} ${slate(`v${VERSION}`)}`;
  const lines = [
    "",
    fitVisible(titleLine, maxW).trimEnd(),
    fitVisible(
      `  ${indigo("╰")}${sky("❯")}${white("_")}${indigo("╯")}  ${muted(tildePath(cwd))}`,
      maxW,
    ).trimEnd(),
    `  ${border("─".repeat(barW))}`,
  ];
  if (layout.showQuickBar) {
    const quickLine =
      layout.tier === "wide" || layout.tier === "standard"
        ? `  ${muted("常用:")} ${slate("/doctor")} ${muted("环境诊断 ·")} ${slate("/skills scan")} ${muted("Skills审计 ·")} ${slate("/agent auth")} ${muted("认证盘点 ·")} ${slate("/git overview")} ${muted("Git概览")}`
        : `  ${muted("常用:")} ${slate("/doctor")} · ${slate("/skills scan")} · ${slate("/agent auth")} · ${slate("/git overview")}`;
    lines.push(fitVisible(quickLine, maxW).trimEnd());
  }
  if (statusText) {
    lines.push(fitVisible(`  ${muted("历史结果 ·")} ${muted(statusText)}`, maxW).trimEnd());
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function printWelcomeHeader(
  statusText: string | null,
  cwd: string,
  termCols?: number,
): void {
  process.stdout.write(formatWelcomeHeader(statusText, cwd, termCols));
}

export interface WorkbenchNotice {
  tone: "ok" | "warn" | "err";
  text: string;
}

export interface WorkbenchMascot {
  tick: number;
  enabled: boolean;
  style: CatStyle;
  hat: CatHat;
  moodOverride: CatMood | null;
  isSleeping: boolean;
  petFrame: number | undefined;
}

export interface WorkbenchHistorySearch {
  query: string;
  match: string | null;
  index: number;
  total: number;
}

export interface WorkbenchViewProps {
  cols: number;
  spin: string;
  runningTasks: TaskRecord[];
  histPos: number;
  history: string[];
  historySearch?: WorkbenchHistorySearch | null;
  pendingConfirm: PendingConfirmation | null;
  confirmBuf: string;
  modulePath: string[];
  buf: string;
  cursor: number;
  recentReports: SessionReport[];
  notice: WorkbenchNotice | null;
  quickIdx: number;
  cwdSwitched: boolean;
  currentCwd: string;
  items: Array<[string, string]>;
  selected: number;
  mascot: WorkbenchMascot;
}

export function WorkbenchView({
  cols,
  spin,
  runningTasks,
  histPos,
  history,
  historySearch = null,
  pendingConfirm,
  confirmBuf,
  modulePath,
  buf,
  cursor,
  recentReports,
  notice,
  quickIdx,
  cwdSwitched,
  currentCwd,
  items,
  selected,
  mascot,
}: WorkbenchViewProps) {
  const beforeCursor = buf.slice(0, cursor);
  const atCursor = [...buf.slice(cursor)][0] ?? " ";
  const afterCursor = buf.slice(cursor + (cursor < buf.length ? atCursor.length : 0));

  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(PAGE_SIZE / 2), Math.max(0, items.length - PAGE_SIZE)),
  );
  const visibleItems = items.slice(windowStart, windowStart + PAGE_SIZE);
  const nameW = Math.min(
    Math.floor(cols * 0.4),
    Math.max(12, ...visibleItems.map(([k]) => Bun.stringWidth(k))) + 2,
  );
  const aboveCount = windowStart;
  const belowCount = Math.max(0, items.length - (windowStart + visibleItems.length));

  const trimmedHead = buf.slice(0, cursor).trimStart();
  const bodyHead = trimmedHead.startsWith("/") ? trimmedHead.slice(1) : trimmedHead;
  const isCatHatPicker = visibleItems.length > 0 && /^cat\s+hat(?:\s|$)/i.test(bodyHead);
  const isCatSkinPicker =
    visibleItems.length > 0 && !isCatHatPicker && /^cat(?:\s|$)/i.test(bodyHead);
  const isCatPicker = isCatSkinPicker || isCatHatPicker;
  const highlightedCatKey = isCatPicker ? items[selected]?.[0] : undefined;
  const highlightedCatParts = highlightedCatKey
    ? (highlightedCatKey.startsWith("/") ? highlightedCatKey.slice(1) : highlightedCatKey).split(
        /\s+/,
      )
    : [];
  const displayCatStyle =
    (isCatSkinPicker ? parseCatStyle(highlightedCatParts[1]) : null) ?? mascot.style;
  const displayCatHat = (isCatHatPicker ? parseCatHat(highlightedCatParts[2]) : null) ?? mascot.hat;

  const layout = deriveLayoutTier(cols);
  const {
    mood: catMood,
    showCat,
    showMiniCat,
    mainWidth,
    boxWidth: catBoxW,
  } = deriveCatStage({
    cols,
    pendingConfirm: pendingConfirm !== null,
    runningTasks: runningTasks.length,
    bufEmpty: buf.length === 0,
    isCatPicker,
    isSleeping: mascot.isSleeping,
    moodOverride: mascot.moodOverride,
    mascotEnabled: mascot.enabled,
    visibleCount: visibleItems.length,
  });

  return (
    <Box flexDirection="row" width={cols} alignItems="flex-end">
      <Box flexDirection="column" width={mainWidth}>
        {/* Live non-blocking background task bar (compact <= 55 cols so window shrink never reflows) */}
        {runningTasks.length > 0 && (
          <Box flexDirection="column" width={mainWidth} paddingLeft={2} paddingRight={1}>
            {runningTasks.map((t) => {
              const cleanProg = t.progress.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*/, "");
              const m = cleanProg.match(/(\d+\/\d+\s*\(\d+%\))(?:\s*·\s*(缓存\s*\d+))?/);
              const compact = m
                ? [m[1], m[2]].filter(Boolean).join(" · ")
                : fitVisible(cleanProg, Math.max(12, Math.min(30, mainWidth - 30))).trimEnd();
              const idPrefix = runningTasks.length > 1 ? `[${t.id}] ` : "";
              return (
                <Box key={t.id} flexDirection="column">
                  <Text wrap="truncate-end">
                    <Text color="#38BDF8">{spin} </Text>
                    <Text color="#F8FAFC" bold>
                      {idPrefix}
                      {t.command}
                    </Text>{" "}
                    <Text color="#38BDF8">进行中</Text>
                    {compact ? <Text color="#94A3B8"> · {compact}</Text> : null}{" "}
                    <Text color="#64748B">({formatElapsed(t.startedAt)})</Text>
                  </Text>
                  {t.scanStages && t.scanStages.length > 0 && cols >= 60 && (
                    <Box flexDirection="column" paddingLeft={2}>
                      {formatScanStages(t.scanStages)
                        .split("\n")
                        .map((stageLine) => (
                          <Text key={stageLine} color="#94A3B8" wrap="truncate-end">
                            {stageLine.trimStart()}
                          </Text>
                        ))}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        )}

        {/* Inline Ctrl+R reverse history search bar (only over allowlisted read-only history) */}
        {historySearch && (
          <Box paddingLeft={2} paddingRight={1}>
            <Text color="#38BDF8" wrap="truncate-end">
              (reverse-i-search){" "}
              <Text color="#F8FAFC" bold>
                '{historySearch.query}'
              </Text>
              :{" "}
              <Text color={historySearch.match ? "#A7F3D0" : "#94A3B8"}>
                {historySearch.match ?? "无匹配"}
              </Text>
              {historySearch.total > 0 ? (
                <Text color="#64748B">
                  {" "}
                  [{historySearch.index + 1}/{historySearch.total}]
                </Text>
              ) : null}{" "}
              <Text color="#475569">· Ctrl+R 下一个 · Enter/Tab 填入 · Esc 恢复草稿</Text>
            </Text>
          </Box>
        )}

        {/* Subtle History X/Y bar while stepping with ↑/↓ */}
        {histPos >= 0 && history.length > 0 && (
          <Box paddingLeft={2} paddingRight={1}>
            <Text color="#475569">
              ──{" "}
              <Text color="#94A3B8">
                History {history.length - histPos}/{history.length}
              </Text>{" "}
              {"─".repeat(Math.max(12, Math.min(72, mainWidth - 22)))}
            </Text>
          </Box>
        )}

        {/* Inline authorization card when a mutating command awaits `yes` */}
        {pendingConfirm ? (
          <ConfirmCard pending={pendingConfirm} input={confirmBuf} width={mainWidth} />
        ) : (
          <>
            {/* Clean borderless prompt aligned to 2-space left gutter */}
            <Box
              width={mainWidth}
              paddingLeft={2}
              paddingRight={1}
              marginTop={runningTasks.length > 0 ? 1 : 0}
            >
              <Text wrap="truncate-start">
                {modulePath.length > 0 && (
                  <Text color="#F8FAFC" bold>
                    {modulePath.join(" / ")}{" "}
                  </Text>
                )}
                <Text color="#38BDF8" bold>
                  ❯{" "}
                </Text>
                {buf.length === 0 ? (
                  <>
                    <Text inverse> </Text>
                    <Text color="#64748B">
                      {runningTasks.length > 0
                        ? "任务运行中，可继续输入命令…"
                        : recentReports.length > 0
                          ? `输入 open 打开最新报告 (${recentReports[0]!.command} · ${recentReports[0]!.format})${recentReports.length > 1 ? `，或 open 选编号` : ""}`
                          : "直接输入命令（或 / 浏览全部）"}
                    </Text>
                  </>
                ) : (
                  <>
                    <Text color="#F8FAFC">{beforeCursor}</Text>
                    <Text inverse color="#F8FAFC">
                      {atCursor}
                    </Text>
                    <Text color="#F8FAFC">{afterCursor}</Text>
                  </>
                )}
              </Text>
            </Box>

            {/* Scrollable candidate dropdown OR bottom status bar */}
            {visibleItems.length > 0 ? (
              <Box flexDirection="column" width="100%" paddingLeft={2} paddingRight={1}>
                {visibleItems.map(([name, desc], offset) => {
                  const realIdx = windowStart + offset;
                  const isSel = realIdx === selected;
                  const paddedName = name + " ".repeat(Math.max(0, nameW - Bun.stringWidth(name)));
                  const needsYes = desc.endsWith(" [需 --yes]");
                  const mainDesc = needsYes ? desc.slice(0, -" [需 --yes]".length) : desc;
                  return (
                    <Box key={name} width="100%" backgroundColor={isSel ? "#1E293B" : undefined}>
                      <Text wrap="truncate-end">
                        <Text color={isSel ? "#38BDF8" : "#64748B"}>{isSel ? "❯ " : "  "}</Text>
                        <Text color={isSel ? "#F8FAFC" : "#38BDF8"} bold={isSel}>
                          {layout.showDescriptions ? paddedName : name}
                        </Text>
                        {layout.showDescriptions && <Text color="#94A3B8">{mainDesc}</Text>}
                        {needsYes && (
                          <Text color="#FBBF24" bold>
                            {" "}
                            ▲ 需确认
                          </Text>
                        )}
                      </Text>
                    </Box>
                  );
                })}
                <Box paddingLeft={2}>
                  <Text color="#64748B" wrap="truncate-end">
                    ↑↓ 选择 · Tab/Enter 选中 · Esc 收起
                    {items.length > PAGE_SIZE
                      ? ` · ${selected + 1}/${items.length}${aboveCount ? ` ↑${aboveCount}` : ""}${belowCount ? ` ↓${belowCount}` : ""}`
                      : ""}
                  </Text>
                </Box>
              </Box>
            ) : (
              <Box paddingLeft={2} paddingRight={1} marginTop={1}>
                {notice ? (
                  <Text wrap="truncate-end">
                    <Text
                      color={
                        notice.tone === "ok"
                          ? "#34D399"
                          : notice.tone === "warn"
                            ? "#FBBF24"
                            : "#FB7185"
                      }
                    >
                      {notice.tone === "ok" ? "✓ " : notice.tone === "warn" ? "▲ " : "✖ "}
                      {notice.text}
                    </Text>
                  </Text>
                ) : layout.showQuickBar && buf.length === 0 && quickIdx >= 0 ? (
                  (() => {
                    const n = QUICK_BAR_CMDS.length;
                    const prev = QUICK_BAR_CMDS[(quickIdx - 1 + n) % n]!;
                    const curr = QUICK_BAR_CMDS[quickIdx]!;
                    const next = QUICK_BAR_CMDS[(quickIdx + 1) % n]!;
                    return (
                      <Text wrap="truncate-end">
                        <Text color="#475569">│ … </Text>
                        <Text color="#64748B">{prev.label}</Text>
                        <Text color="#475569"> </Text>
                        <Text backgroundColor="#1E293B" color="#38BDF8" bold>
                          {` ${curr.label} `}
                        </Text>
                        <Text color="#475569"> </Text>
                        <Text color="#64748B">{next.label}</Text>
                        <Text color="#475569"> … │ </Text>
                        <Text color="#94A3B8">Enter/Tab</Text>
                        <Text color="#64748B"> 填入</Text>
                      </Text>
                    );
                  })()
                ) : (
                  <Text wrap="truncate-end">
                    {cwdSwitched && (
                      <>
                        <Text color="#38BDF8">{tildePath(currentCwd)}</Text>
                        <Text color="#475569"> │ </Text>
                      </>
                    )}
                    {runningTasks.length > 0 && (
                      <>
                        <Text color="#FBBF24">● {runningTasks.length} 个任务运行中</Text>
                        <Text color="#475569"> │ </Text>
                      </>
                    )}
                    {modulePath.length > 0 && (
                      <>
                        <Text color="#38BDF8">/{modulePath.join(" / ")}</Text>
                        <Text color="#475569"> │ </Text>
                      </>
                    )}
                    {runningTasks.length > 0 ? (
                      <>
                        <Text color="#94A3B8">Esc</Text>
                        <Text color="#64748B"> 取消 · </Text>
                        <Text color="#94A3B8">tasks</Text>
                        <Text color="#64748B"> 任务 · </Text>
                        <Text color="#94A3B8">exit</Text>
                        <Text color="#64748B"> 退出</Text>
                      </>
                    ) : buf.trim().length > 0 && buf.endsWith(" ") ? (
                      <>
                        <Text color="#94A3B8">Enter</Text>
                        <Text color="#64748B"> 执行 · </Text>
                        <Text color="#94A3B8">-</Text>
                        <Text color="#64748B"> 参数 · </Text>
                        <Text color="#94A3B8">Esc</Text>
                        <Text color="#64748B"> 清空</Text>
                      </>
                    ) : !layout.showQuickBar ? (
                      <>
                        <Text color="#94A3B8">/</Text>
                        <Text color="#64748B"> 命令 · </Text>
                        <Text color="#94A3B8">Esc×2</Text>
                        <Text color="#64748B"> 退出</Text>
                      </>
                    ) : (
                      <>
                        <Text color="#94A3B8">←→</Text>
                        <Text color="#64748B"> 快捷 · </Text>
                        <Text color="#94A3B8">↑↓</Text>
                        <Text color="#64748B"> 历史 · </Text>
                        <Text color="#94A3B8">Ctrl+O</Text>
                        <Text color="#64748B"> 展开 · </Text>
                        <Text color="#94A3B8">Esc×2</Text>
                        <Text color="#64748B"> 退出</Text>
                      </>
                    )}
                    {showMiniCat && (
                      <>
                        <Text color="#475569"> </Text>
                        <CatMiniFace mood={catMood} tick={mascot.tick} />
                      </>
                    )}
                  </Text>
                )}
              </Box>
            )}
          </>
        )}
      </Box>
      {showCat && (
        <Box width={catBoxW} justifyContent="flex-end" paddingRight={1}>
          <CatMascot
            mood={catMood}
            tick={mascot.tick}
            style={displayCatStyle}
            hat={displayCatHat}
            petFrame={mascot.petFrame}
          />
        </Box>
      )}
    </Box>
  );
}
