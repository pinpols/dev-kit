/**
 * Non-blocking inline interactive workbench powered by React + Ink.
 *
 * Stage F (design §13.2.3):
 *   - Non-mutating commands run in-process via `TaskManager` so the input bar
 *     stays live below while `/skills scan` or other checks run.
 *   - Live running task strip above the input bar shows spinner, task ID,
 *     elapsed clock, and real-time progress; `Ctrl-C` on empty input cancels
 *     the active task cleanly via `AbortSignal`.
 *   - `/tasks`, `/tasks cancel [id]`, `/tasks show <id>` manage session tasks.
 *   - Mutating (`requiresYes`) commands run through an inline ConfirmCard
 *     with dedicated zero-history `yes` confirmation.
 */
import { render, useApp, useStdout, useWindowSize } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Registry } from "../cli/registry.ts";
import { expandUser, loadConfig } from "../core/config.ts";
import { describe, latest } from "../core/summary.ts";
import { loadUsageScores } from "../core/usage.ts";
import { formatFromPath, formatTaskBlock, type SessionReport } from "../ui/task-block.ts";
import { type MascotSettings, resolveMascotSettings } from "./cat-mascot.tsx";
import type { PendingConfirmation } from "./confirm-card.tsx";
import { findHistoryMatches } from "./history-search.ts";
import { buildSuggestions, handleTasksBuiltin, submitWorkbenchCommand } from "./ink-commands.ts";
import { useWorkbenchInput } from "./ink-input.ts";
import type { Session } from "./session.ts";
import { TaskManager } from "./tasks.ts";
import { SPINNER } from "./ui-constants.ts";
import { type MascotApi, useMascot } from "./use-mascot.ts";
import { useTaskFeed } from "./use-task-feed.ts";
import { printWelcomeHeader, WorkbenchView } from "./workbench-view.tsx";

function WorkbenchApp({
  registry,
  session,
  initialStatus,
  cwd,
  dbPath,
  initialUsage,
  initialHistory,
  initialMascot,
}: {
  registry: Registry;
  session: Session;
  initialStatus: string | null;
  cwd: string;
  dbPath: string;
  initialUsage: Map<string, number>;
  initialHistory: string[];
  initialMascot: MascotSettings;
}) {
  const { exit, suspendTerminal } = useApp();
  const { write: writeScrollback } = useStdout();
  const { columns } = useWindowSize();
  // Keep a 4-column safety margin so CJK/box width differences never wrap in Terminal.app.
  const cols = Math.max(40, (columns || 80) - 4);

  const taskManagerRef = useRef<TaskManager>(new TaskManager());
  const [usageScores, setUsageScores] = useState<Map<string, number>>(() => new Map(initialUsage));
  const [modulePath, setModulePath] = useState<string[]>([...session.module]);
  const [buf, setBufState] = useState("");
  const bufRef = useRef("");
  const setBuf = useCallback((next: string | ((prev: string) => string)) => {
    setBufState((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      bufRef.current = value;
      return value;
    });
  }, []);
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [confirmBuf, setConfirmBuf] = useState("");
  const [recentReports, setRecentReports] = useState<SessionReport[]>([]);
  const [currentCwd, setCurrentCwd] = useState(cwd);
  const [cwdSwitched, setCwdSwitched] = useState(false);
  const prevCwdRef = useRef(cwd);
  const [quickIdx, setQuickIdx] = useState(-1);
  const lastEscAtRef = useRef(0);
  const lastFinishedTaskIdRef = useRef<string | null>(null);
  const mascotRef = useRef<MascotApi | null>(null);

  const prevSelectedKeyRef = useRef<string | null>(null);
  const historyRef = useRef<string[]>([...initialHistory]);
  const [histPos, setHistPos] = useState(-1);
  const savedBufRef = useRef("");
  const [searchMode, setSearchMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIdx, setSearchIdx] = useState(0);
  const searchDraftRef = useRef("");
  const searchMatches = useMemo(
    () => (searchMode ? findHistoryMatches(historyRef.current, searchQuery) : []),
    [searchMode, searchQuery],
  );

  const { runningTasks, refresh: refreshRunningTasks } = useTaskFeed({
    manager: taskManagerRef.current,
    onFinish: (task) => {
      mascotRef.current?.markActivity();
      lastFinishedTaskIdRef.current = task.id;
      mascotRef.current?.flashMood(
        task.state === "done"
          ? "happy"
          : task.state === "cancelled" || task.exitCode === 1 || task.exitCode === 3
            ? "warn"
            : "error",
      );
      const artifacts = task.reports ?? [];
      if (artifacts.length > 0) {
        setRecentReports((prev) => {
          const added: SessionReport[] = artifacts.map((a) => ({
            taskId: task.id,
            command: task.command,
            path: a.path,
            format: a.format || formatFromPath(a.path),
          }));
          const addedPaths = new Set(added.map((a) => a.path));
          const dedup = [...added, ...prev.filter((r) => !addedPaths.has(r.path))];
          return dedup.slice(0, 20);
        });
      }
      writeScrollback(`${formatTaskBlock(task, { collapse: true })}\n\n`);
    },
  });

  const mascot = useMascot({ initial: initialMascot, active: runningTasks.length > 0 });
  mascotRef.current = mascot;

  const { prefixLen, items } = useMemo(
    () =>
      buildSuggestions({
        registry,
        modulePath,
        buf,
        cursor,
        dismissed,
        histPos,
        usageScores,
        recentReports,
      }),
    [registry, modulePath, buf, cursor, dismissed, histPos, usageScores, recentReports],
  );

  useEffect(() => {
    if (items.length === 0) {
      setSelected(0);
      setNavigated(false);
      prevSelectedKeyRef.current = null;
      return;
    }
    const prevKey = prevSelectedKeyRef.current;
    if (prevKey) {
      const idx = items.findIndex(([k]) => k === prevKey);
      if (idx >= 0) {
        setSelected(idx);
        return;
      }
    }
    if (selected >= items.length) setSelected(0);
  }, [items, selected]);

  const selectIndex = (idx: number) => {
    setSelected(idx);
    prevSelectedKeyRef.current = items[idx]?.[0] ?? null;
  };

  const applyCandidate = (idx: number) => {
    const picked = items[idx];
    if (!picked) return;
    const [word] = picked;
    const headChars = [...buf.slice(0, cursor)];
    const tail = buf.slice(cursor);
    const base =
      prefixLen > 0
        ? headChars.slice(0, headChars.length - prefixLen).join("")
        : buf.slice(0, cursor);
    const addSpace = !word.endsWith("=") && !tail.startsWith(" ");
    const inserted = `${base}${word}${addSpace ? " " : ""}`;
    setBuf(`${inserted}${tail}`);
    setCursor(inserted.length);
    setSelected(0);
    prevSelectedKeyRef.current = null;
    setNavigated(false);
    setDismissed(false);
  };

  const remember = (line: string) => {
    const hist = historyRef.current;
    const at = hist.indexOf(line);
    if (at >= 0) hist.splice(at, 1);
    hist.unshift(line);
  };

  const submitCommand = (rawLine: string) =>
    submitWorkbenchCommand(rawLine, {
      registry,
      session,
      dbPath,
      tm: taskManagerRef.current,
      mascot,
      currentCwd,
      cwdSwitched,
      prevCwdRef,
      lastFinishedTaskId: lastFinishedTaskIdRef.current,
      recentReports,
      usageScores,
      resetInput: () => {
        setBuf("");
        setCursor(0);
        setSelected(0);
        prevSelectedKeyRef.current = null;
        setNavigated(false);
        setDismissed(false);
        setHistPos(-1);
      },
      exit,
      setModulePath,
      setCurrentCwd,
      setCwdSwitched,
      setConfirmBuf,
      setPendingConfirm,
      remember,
      incrementUsage: (cmdId) =>
        setUsageScores((prev) => {
          const next = new Map(prev);
          next.set(cmdId, (next.get(cmdId) ?? 0) + 1);
          return next;
        }),
      refreshRunningTasks,
      writeScrollback,
    });

  useWorkbenchInput({
    registry,
    modulePath,
    initialStatus,
    cwd,
    tm: taskManagerRef.current,
    mascot,
    runningTasks,
    buf,
    bufRef,
    cursor,
    items,
    selected,
    navigated,
    dismissed,
    histPos,
    historyRef,
    savedBufRef,
    prevSelectedKeyRef,
    quickIdx,
    lastEscAtRef,
    pendingConfirm,
    confirmBuf,
    searchMode,
    searchMatches,
    searchIdx,
    searchDraftRef,
    setBuf,
    setCursor,
    setSelected,
    setNavigated,
    setDismissed,
    setHistPos,
    setQuickIdx,
    setConfirmBuf,
    setSearchMode,
    setSearchQuery,
    setSearchIdx,
    selectIndex,
    applyCandidate,
    submitCommand,
    showLatestTask: () =>
      handleTasksBuiltin({
        tm: taskManagerRef.current,
        words: ["tasks", "show"],
        lastFinishedTaskId: lastFinishedTaskIdRef.current,
        showNotice: mascot.showNotice,
        writeScrollback,
      }),
    suspendTerminal,
    exit,
  });

  const spin = SPINNER[mascot.tick % SPINNER.length]!;
  const isSleeping = mascot.isSleeping(buf.length === 0);

  return (
    <WorkbenchView
      cols={cols}
      spin={spin}
      runningTasks={runningTasks}
      histPos={histPos}
      history={historyRef.current}
      historySearch={
        searchMode
          ? {
              query: searchQuery,
              match: searchMatches[searchIdx] ?? null,
              index: searchIdx,
              total: searchMatches.length,
            }
          : null
      }
      pendingConfirm={pendingConfirm}
      confirmBuf={confirmBuf}
      modulePath={modulePath}
      buf={buf}
      cursor={cursor}
      recentReports={recentReports}
      notice={mascot.notice}
      quickIdx={quickIdx}
      cwdSwitched={cwdSwitched}
      currentCwd={currentCwd}
      items={items}
      selected={selected}
      mascot={{
        tick: mascot.tick,
        enabled: mascot.enabled,
        style: mascot.style,
        hat: mascot.hat,
        moodOverride: mascot.moodOverride,
        isSleeping,
        petFrame: mascot.petFrame,
      }}
    />
  );
}

export async function runInkWorkbench(registry: Registry, session: Session): Promise<number> {
  // Gently widen narrow macOS Terminal.app windows on launch (opt-out via DEVKIT_NO_RESIZE=1)
  if (
    process.platform === "darwin" &&
    process.stdout.isTTY &&
    !process.env.CI &&
    process.env.DEVKIT_NO_RESIZE !== "1" &&
    (process.stdout.columns ?? 80) < 100
  ) {
    const targetCols = Math.max(100, Number(process.env.DEVKIT_COLS) || 112);
    const rows = Math.max(24, process.stdout.rows || 32);
    process.stdout.write(`\x1b[8;${rows};${targetCols}t`);
  }
  let dbPath = expandUser("~/.local/share/devkit/devkit.db");
  let data: Record<string, unknown>;
  let initialMascot: MascotSettings;
  try {
    const cfg = loadConfig();
    dbPath = expandUser(cfg.storage!.db_path);
    data = latest(dbPath);
    initialMascot = resolveMascotSettings(cfg);
  } catch {
    data = { state: "unavailable" };
    initialMascot = resolveMascotSettings();
  }
  const initialUsage = loadUsageScores(dbPath);
  // Session history is strictly in-memory whitelisted command names (AGENTS.md);
  // never seed `↑`/`↓` recall from cross-session SQLite records.
  const initialHistory: string[] = [];
  const statusText = data.state === "ok" ? describe(data) : null;
  const cwd = process.cwd();
  printWelcomeHeader(statusText, cwd);
  const instance = render(
    <WorkbenchApp
      registry={registry}
      session={session}
      initialStatus={statusText}
      cwd={cwd}
      dbPath={dbPath}
      initialUsage={initialUsage}
      initialHistory={initialHistory}
      initialMascot={initialMascot}
    />,
    { exitOnCtrlC: false, interactive: true, maxFps: 15 },
  );
  await instance.waitUntilExit();
  return 0;
}
