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
 *   - Mutating (`requiresYes`) commands still run synchronously inside
 *     `suspendTerminal()` with dedicated interactive `yes` confirmation.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { render, useApp, useInput, useStdout, useWindowSize } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { executeCaptured } from "../cli/dispatch.ts";
import { parse } from "../cli/parse.ts";
import type { Registry } from "../cli/registry.ts";
import { expandUser, loadConfig } from "../core/config.ts";
import { isDir } from "../core/fs.ts";
import { describe, latest } from "../core/summary.ts";
import { loadRecentCommands, loadUsageScores, recordCommandUsage } from "../core/usage.ts";
import {
  extractReportPaths,
  formatFromPath,
  formatTaskBlock,
  formatTaskList,
  type SessionReport,
} from "../ui/task-block.ts";
import { tildePath } from "../ui/theme.ts";
import { workbenchSuggestions } from "./candidates.ts";
import { type MascotSettings, resolveMascotSettings } from "./cat-mascot.tsx";
import type { PendingConfirmation } from "./confirm-card.tsx";
import { findHistoryMatches } from "./history-search.ts";
import type { Session } from "./session.ts";
import { ShlexError, shlexSplit } from "./shlex.ts";
import { TaskManager, type TaskRecord } from "./tasks.ts";
import { QUICK_BAR_CMDS, SPINNER } from "./ui-constants.ts";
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
  const [quickIdx, setQuickIdx] = useState(-1); // >= 0 when cycling horizontal quick-bar via ←/→
  const lastEscAtRef = useRef(0);
  const lastFinishedTaskIdRef = useRef<string | null>(null);
  // The mascot hook owns notice/mood timers; `onFinish` below may fire before
  // the next render, so it reaches the latest API through a ref.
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

  // Subscribe to background TaskManager updates and print completed outputs cleanly into scrollback.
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
      // Track generated report files for multi-task `open` picker
      const paths = extractReportPaths(task.stdout);
      if (paths.length > 0) {
        setRecentReports((prev) => {
          const added: SessionReport[] = paths.map((p) => ({
            taskId: task.id,
            command: task.command,
            path: p,
            format: formatFromPath(p),
          }));
          const dedup = [...added, ...prev.filter((r) => !paths.includes(r.path))];
          return dedup.slice(0, 20);
        });
      }
      writeScrollback(`${formatTaskBlock(task, { collapse: true })}\n\n`);
    },
  });

  const mascot = useMascot({ initial: initialMascot, active: runningTasks.length > 0 });
  mascotRef.current = mascot;

  const { prefixLen, items } = useMemo(() => {
    if (dismissed || histPos >= 0 || !buf.trim()) {
      return { prefixLen: 0, items: [] as Array<[string, string]> };
    }
    const head = buf.slice(0, cursor);
    // Interactive `open ` picker when multiple/recent reports exist in this session!
    const openMatch = head.match(/^\/?open\s+(.*)$/i);
    if (openMatch) {
      const q = (openMatch[1] ?? "").trim().toLowerCase();
      const map = new Map<string, string>();
      recentReports.forEach((r, idx) => {
        const num = idx + 1;
        const key = `${head.startsWith("/") ? "/" : ""}open ${num}`;
        const desc = `[${r.taskId} · ${r.command} · ${r.format}] ${tildePath(r.path)}`;
        if (
          !q ||
          String(num).startsWith(q) ||
          r.command.toLowerCase().includes(q) ||
          r.format.toLowerCase().includes(q) ||
          r.path.toLowerCase().includes(q)
        ) {
          map.set(key, desc);
        }
      });
      for (const [fmt, label] of [
        ["html", "打开最新 HTML 报告"],
        ["md", "打开最新 Markdown 报告"],
        ["csv", "打开最新 CSV 表格"],
        ["dir", "在访达中打开报告目录"],
      ] as const) {
        const key = `${head.startsWith("/") ? "/" : ""}open ${fmt}`;
        if (!q || fmt.startsWith(q)) map.set(key, label);
      }
      return { prefixLen: [...head.trimStart()].length, items: [...map.entries()] };
    }
    const [pLen, map] = workbenchSuggestions(registry, modulePath, head, usageScores);
    return { prefixLen: pLen, items: [...map.entries()] };
  }, [registry, modulePath, buf, cursor, dismissed, histPos, usageScores, recentReports]);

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
    const next = `${inserted}${tail}`;
    setBuf(next);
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

  const handleTasksBuiltin = (words: string[]) => {
    const tm = taskManagerRef.current;
    const sub = words[1];
    if (sub === "cancel") {
      const target = tm.cancel(words[2]);
      mascot.showNotice(
        "warn",
        target ? `已请求取消任务 ${target.id} (${target.command})` : "当前没有运行中的任务",
      );
      return;
    }
    if (sub === "show") {
      const targetId = words[2] ?? lastFinishedTaskIdRef.current;
      const t = targetId ? tm.get(targetId) : undefined;
      if (!t) {
        mascot.showNotice("err", targetId ? `未找到任务 ${targetId}` : "尚无已完成的任务可展开");
        return;
      }
      writeScrollback(`${formatTaskBlock(t, { collapse: false })}\n\n`);
      return;
    }
    const all = tm.list();
    if (all.length === 0) {
      mascot.showNotice("warn", "本次会话暂无后台任务记录");
      return;
    }
    writeScrollback(`${formatTaskList(all)}\n\n`);
  };

  const submitCommand = async (rawLine: string) => {
    const trimmed = rawLine.trim();
    setBuf("");
    setCursor(0);
    setSelected(0);
    prevSelectedKeyRef.current = null;
    setNavigated(false);
    setDismissed(false);
    setHistPos(-1);
    if (!trimmed) return;

    if (trimmed === "/exit" || trimmed === "exit") {
      taskManagerRef.current.cancelAll();
      exit();
      return;
    }

    if (trimmed.startsWith("/ ")) {
      mascot.showNotice("warn", "请输入命令名，或直接输入 / 浏览全部命令");
      return;
    }

    const commandBody = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;

    let words: string[];
    try {
      words = shlexSplit(commandBody);
    } catch (e) {
      if (e instanceof ShlexError) {
        mascot.showNotice("err", "引号或转义未完成");
        return;
      }
      throw e;
    }

    if (words[0] === "tasks") {
      handleTasksBuiltin(words);
      return;
    }

    if (mascot.handleCommand(words)) return;

    if (words[0] === "pwd") {
      mascot.showNotice("ok", `当前工作目录: ${tildePath(currentCwd)}`);
      return;
    }

    if (words[0] === "cd") {
      const rawTarget = words[1] ?? homedir();
      const targetPath =
        rawTarget === "-" ? prevCwdRef.current : resolve(currentCwd, expandUser(rawTarget));
      if (!isDir(targetPath)) {
        mascot.showNotice("err", `目录不存在: ${rawTarget}`);
        return;
      }
      try {
        const real = realpathSync(targetPath);
        process.chdir(real);
        prevCwdRef.current = currentCwd;
        setCurrentCwd(real);
        setCwdSwitched(true);
        mascot.showNotice("ok", `工作目录已切换至 ${tildePath(real)}（报告默认输出至此）`);
      } catch {
        mascot.showNotice("err", `无法切换目录: ${rawTarget}`);
      }
      return;
    }

    if (words[0] === "open") {
      const arg = words[1];
      const openArgv = ["skills", "reports", "--open"];
      if (!arg && recentReports.length > 0) {
        openArgv.push("--path", recentReports[0]!.path);
      } else if (arg && /^\d+$/.test(arg)) {
        const picked = recentReports[Number(arg) - 1];
        if (!picked) {
          mascot.showNotice("warn", `未找到编号 ${arg} 的报告（共 ${recentReports.length} 份）`);
          return;
        }
        openArgv.push("--path", picked.path);
      } else if (arg && ["html", "md", "csv", "dir"].includes(arg)) {
        openArgv.push("--format", arg);
      } else if (arg) {
        openArgv.push("--path", arg);
      }
      const res = await executeCaptured(registry, openArgv);
      const raw = (res.stdout.trimEnd() || res.stderr.trimEnd()).replace(/^ERROR:\s*/, "").trim();
      if (raw) {
        mascot.showNotice(res.code === 0 ? "ok" : "warn", raw);
      }
      return;
    }

    if (commandBody === "back") {
      session.module = [];
      setModulePath([]);
      mascot.showNotice("ok", "已返回根层");
      return;
    }

    if (commandBody === "" || commandBody === "help") {
      const res = await executeCaptured(registry, [...session.module, "--help"]);
      writeScrollback(`${res.stdout}\n`);
      return;
    }

    if (!words.length || words[0]!.startsWith("-")) {
      mascot.showNotice("warn", "请输入完整命令");
      return;
    }

    // Enter module scope if user typed a bare group name like `/skills`
    if (!session.module.length && words.length === 1) {
      const child = registry.root.children.get(words[0]!);
      if (child?.children.size) {
        session.module = words;
        setModulePath([...words]);
        mascot.showNotice("ok", `已进入 /${words[0]}（输入 / 查看子命令，/back 返回）`);
        return;
      }
    }

    const argv = [...session.module, ...words];
    // When user switched working directory via `cd` and requests report output
    // without an explicit `--output-dir`, save reports directly into the new cwd!
    const wantsReport = argv.includes("--report") || argv.includes("--report-format");
    const hasOutputDir = argv.some((a) => a === "--output-dir" || a.startsWith("--output-dir="));
    if (cwdSwitched && wantsReport && !hasOutputDir) {
      argv.push("--output-dir", currentCwd);
    }
    let isMutating = false;
    let normalizedCmdId: string | null = null;
    let hasNoArgs = false;
    try {
      const parsed = parse(registry, argv);
      if (parsed.kind === "args") {
        normalizedCmdId = `/${parsed.spec.path.join(" ")}`;
        hasNoArgs = argv.length === parsed.spec.path.length;
        if (parsed.spec.requiresYes) isMutating = true;
      }
    } catch {
      const [, near] = workbenchSuggestions(registry, session.module, trimmed, usageScores);
      const best = [...near.keys()][0];
      mascot.showNotice(
        "err",
        best
          ? `未识别 "${trimmed}"，试试 ${best}（或输入 / 浏览）`
          : `未识别命令 "${trimmed}" · 按 ←→ 选快捷命令或输入 / 浏览`,
      );
      return;
    }

    // Mutating (`requiresYes`) commands run through the unified `authorize()` gate
    // with an inline Ink authorization card (no terminal flicker,
    // zero history, default-cancel, never caches approval across calls).
    if (isMutating) {
      const startedAt = Date.now();
      const res = await executeCaptured(registry, argv, {
        signal: new AbortController().signal,
        confirm: (operation, descriptor) =>
          new Promise<boolean>((resolveConfirm) => {
            setConfirmBuf("");
            setPendingConfirm({
              command: trimmed,
              operation,
              descriptor,
              resolve: (approved) => {
                setPendingConfirm(null);
                setConfirmBuf("");
                resolveConfirm(approved);
              },
            });
          }),
      });
      const finishedAt = Date.now();
      if (res.code === 2 && res.stderr.includes("操作已取消")) {
        mascot.showNotice("warn", res.stderr.replace(/^ERROR:\s*/, "").trim());
        return;
      }
      const syntheticTask: TaskRecord = {
        id: "op",
        command: trimmed,
        argv,
        state: res.code === 0 ? "done" : "failed",
        startedAt,
        finishedAt,
        exitCode: res.code,
        progress: "",
        stdout: res.stdout,
        stderr: res.stderr,
        controller: new AbortController(),
      };
      mascot.flashMood(
        res.code === 0 ? "happy" : res.code === 1 || res.code === 3 ? "warn" : "error",
      );
      writeScrollback(`${formatTaskBlock(syntheticTask, { collapse: true })}\n\n`);
      return;
    }

    // Non-mutating command -> run non-blocking via TaskManager (no duplicate echo line;
    // active progress shows in the live strip, and completion prints one clean result block).
    const tm = taskManagerRef.current;
    tm.start(trimmed, argv, async ({ signal, progress }) => {
      const res = await executeCaptured(registry, argv, { signal, progress });
      if (normalizedCmdId && hasNoArgs && (res.code === 0 || res.code === 1 || res.code === 3)) {
        // Store ONLY argument-free normalized read-only commands in memory (never args/secrets)
        remember(normalizedCmdId.slice(1));
      }
      if (normalizedCmdId && (res.code === 0 || res.code === 1 || res.code === 3)) {
        recordCommandUsage(dbPath, normalizedCmdId, { bypassDebounce: true });
        setUsageScores((prev) => {
          const next = new Map(prev);
          next.set(normalizedCmdId, (next.get(normalizedCmdId) ?? 0) + 1);
          return next;
        });
      }
      return { code: res.code, stdout: res.stdout, stderr: res.stderr };
    });
    refreshRunningTasks();
  };

  useInput((input, key) => {
    mascot.markActivity();

    // Isolated zero-history input handler while inline ConfirmCard is active.
    // Default-cancel on Esc, Ctrl+C, Ctrl+D, empty Enter, or any input !== "yes".
    if (pendingConfirm) {
      if (key.escape || (key.ctrl && (input === "c" || input === "d"))) {
        pendingConfirm.resolve(false);
        return;
      }
      if (key.return) {
        pendingConfirm.resolve(confirmBuf.trim() === "yes");
        return;
      }
      if (key.backspace || key.delete) {
        setConfirmBuf((b) => {
          const chars = [...b];
          chars.pop();
          return chars.join("");
        });
        return;
      }
      if (input && !key.ctrl && !key.meta && !/[\r\n]/.test(input)) {
        setConfirmBuf((b) => b + input);
      }
      return;
    }

    if (searchMode) {
      if (key.escape || (key.ctrl && input === "c")) {
        setSearchMode(false);
        setSearchQuery("");
        setSearchIdx(0);
        setBuf(searchDraftRef.current);
        setCursor(searchDraftRef.current.length);
        return;
      }
      if (key.ctrl && input === "r") {
        if (searchMatches.length > 0) {
          setSearchIdx((i) => (i + 1) % searchMatches.length);
        }
        return;
      }
      if (key.return || key.tab) {
        const picked = searchMatches[searchIdx];
        setSearchMode(false);
        setSearchQuery("");
        setSearchIdx(0);
        if (picked) {
          setBuf(picked);
          setCursor(picked.length);
          setDismissed(true);
        } else {
          setBuf(searchDraftRef.current);
          setCursor(searchDraftRef.current.length);
        }
        return;
      }
      if (key.backspace || key.delete) {
        setSearchQuery((q) => q.slice(0, -1));
        setSearchIdx(0);
        return;
      }
      if (input && !key.ctrl && !key.meta && !/[\r\n]/.test(input)) {
        setSearchQuery((q) => q + input);
        setSearchIdx(0);
      }
      return;
    }

    if (key.ctrl && input === "r") {
      searchDraftRef.current = buf;
      setSearchMode(true);
      setSearchQuery("");
      setSearchIdx(0);
      setHistPos(-1);
      setQuickIdx(-1);
      setDismissed(true);
      return;
    }

    if (key.ctrl && input === "c") {
      if (buf.length > 0 || histPos >= 0) {
        setBuf("");
        setCursor(0);
        setSelected(0);
        setHistPos(-1);
        setQuickIdx(-1);
        prevSelectedKeyRef.current = null;
        setNavigated(false);
        setDismissed(false);
      } else if (runningTasks.length > 0) {
        taskManagerRef.current.cancel();
      }
      return;
    }

    if (key.ctrl && input === "d") {
      if (buf.length === 0) {
        taskManagerRef.current.cancelAll();
        exit();
      }
      return;
    }

    if (key.ctrl && input === "o") {
      handleTasksBuiltin(["tasks", "show"]);
      return;
    }

    if (key.ctrl && input === "l") {
      void suspendTerminal(() => {
        process.stdout.write("\x1b[2J\x1b[H");
        printWelcomeHeader(initialStatus, cwd);
      });
      return;
    }

    if (key.escape) {
      if (items.length > 0 && !dismissed) {
        setDismissed(true);
        setNavigated(false);
        return;
      }
      if (buf.length > 0 || histPos >= 0 || quickIdx >= 0) {
        setBuf("");
        setCursor(0);
        setHistPos(-1);
        setQuickIdx(-1);
        setDismissed(false);
        setNavigated(false);
        return;
      }
      if (runningTasks.length > 0) {
        taskManagerRef.current.cancel();
        return;
      }
      const now = Date.now();
      if (now - lastEscAtRef.current < 1500) {
        taskManagerRef.current.cancelAll();
        exit();
      } else {
        lastEscAtRef.current = now;
        mascot.showNotice("warn", "再按一次 Esc 退出工作台");
      }
      return;
    }

    if (key.tab) {
      if (items.length > 0) {
        applyCandidate(selected);
      } else if (buf.length === 0 && quickIdx >= 0) {
        const picked = QUICK_BAR_CMDS[quickIdx];
        if (picked) {
          const next = `${picked.cmd} `;
          setBuf(next);
          setCursor(next.length);
          setQuickIdx(-1);
        }
      }
      return;
    }

    if (key.return) {
      const liveBuf = bufRef.current;
      if (liveBuf.length === 0 && quickIdx >= 0) {
        const picked = QUICK_BAR_CMDS[quickIdx];
        if (picked) {
          const next = `${picked.cmd} `;
          setBuf(next);
          setCursor(next.length);
          setQuickIdx(-1);
        }
        return;
      }
      if (items.length > 0) {
        const trimmed = liveBuf.trim();
        const body = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
        const head = body.split(/\s+/)[0] ?? "";
        let isExact = ["exit", "help", "back", "tasks", "open", "cd", "pwd", "pet", "cat"].includes(
          head,
        );
        if (!isExact && body) {
          try {
            const words = shlexSplit(body);
            const parsed = parse(registry, [...modulePath, ...words]);
            if (parsed.kind === "args" || parsed.kind === "help" || parsed.kind === "version") {
              isExact = true;
            }
          } catch {}
        }
        // Live hidden `cat` / `cat hat` picker:
        // - Bare `cat` + Enter (without navigating) cycles to next skin
        // - Navigated or `cat <...>` + Enter confirms the highlighted skin/hat in one step
        //   (picking `cat hat` drills smoothly into the hat list)
        if (head.toLowerCase() === "cat") {
          const pickedKey = items[selected]?.[0];
          if (pickedKey && (navigated || body.includes(" ") || liveBuf.endsWith(" "))) {
            const cleanPicked = pickedKey.startsWith("/") ? pickedKey.slice(1) : pickedKey;
            if (cleanPicked === "cat hat") {
              applyCandidate(selected);
              return;
            }
            void submitCommand(cleanPicked);
            return;
          }
        }
        // W1.6: if user navigated or hasn't finished typing an exact command,
        // Enter accepts the highlighted candidate into the buffer without executing.
        if (navigated || !isExact) {
          applyCandidate(selected);
          return;
        }
      }
      void submitCommand(liveBuf);
      return;
    }

    if (key.downArrow) {
      if (items.length > 0) {
        selectIndex((selected + 1) % items.length);
        setNavigated(true);
        return;
      }
      const hist = historyRef.current;
      if (histPos > 0) {
        const nextIdx = histPos - 1;
        setHistPos(nextIdx);
        const next = hist[nextIdx] ?? "";
        setBuf(next);
        setCursor(next.length);
      } else if (histPos === 0) {
        setHistPos(-1);
        setBuf(savedBufRef.current);
        setCursor(savedBufRef.current.length);
      }
      return;
    }

    if (key.upArrow) {
      if (items.length > 0) {
        selectIndex((selected - 1 + items.length) % items.length);
        setNavigated(true);
        return;
      }
      const hist = historyRef.current;
      if (hist.length > 0 && histPos + 1 < hist.length) {
        if (histPos === -1) savedBufRef.current = buf;
        const nextIdx = histPos + 1;
        setHistPos(nextIdx);
        const next = hist[nextIdx] ?? "";
        setBuf(next);
        setCursor(next.length);
      }
      return;
    }

    if (key.leftArrow) {
      if (buf.length === 0) {
        setQuickIdx((i) => (i <= 0 ? QUICK_BAR_CMDS.length - 1 : i - 1));
        return;
      }
      if (cursor > 0) {
        const chars = [...buf.slice(0, cursor)];
        chars.pop();
        setCursor(chars.join("").length);
      }
      return;
    }

    if (key.rightArrow) {
      if (buf.length === 0) {
        setQuickIdx((i) => (i + 1) % QUICK_BAR_CMDS.length);
        return;
      }
      if (cursor < buf.length) {
        const nextChar = [...buf.slice(cursor)][0] ?? "";
        setCursor(cursor + nextChar.length);
      }
      return;
    }

    if (key.home || (key.ctrl && input === "a")) {
      setCursor(0);
      return;
    }

    if (key.end || (key.ctrl && input === "e")) {
      setCursor(buf.length);
      return;
    }

    if (key.ctrl && input === "u") {
      setBuf((b) => b.slice(cursor));
      setCursor(0);
      setHistPos(-1);
      setDismissed(false);
      setNavigated(false);
      return;
    }

    if (key.backspace || key.delete) {
      if (cursor > 0) {
        const before = [...buf.slice(0, cursor)];
        before.pop();
        const nb = before.join("");
        setBuf(nb + buf.slice(cursor));
        setCursor(nb.length);
        setHistPos(-1);
        setDismissed(false);
        setNavigated(false);
      }
      return;
    }

    if (input && !key.ctrl && !key.meta) {
      mascot.clearTransient();
      setHistPos(-1);
      setQuickIdx(-1);
      setBuf((b) => b.slice(0, cursor) + input + b.slice(cursor));
      setCursor((c) => c + input.length);
      setDismissed(false);
      setNavigated(false);
    }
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
  const initialHistory = loadRecentCommands(dbPath);
  // Only show a calm summary line on the landing screen when a real scan exists;
  // omit noisy WAL/empty-DB notices (still available via `/status`).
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
