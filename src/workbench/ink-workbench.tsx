/**
 * Claude-Code-style non-blocking interactive workbench powered by React + Ink.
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
import { Box, render, Text, useApp, useInput, useStdout, useWindowSize } from "ink";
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
import { fitVisible, tildePath } from "../ui/theme.ts";
import { VERSION } from "../version.ts";
import { workbenchSuggestions } from "./candidates.ts";
import {
  CAT_HAT_LABELS,
  CAT_STAGE_WIDTH,
  CAT_STYLE_LABELS,
  CatMascot,
  CatMiniFace,
  type CatMood,
  type MascotSettings,
  nextCatHat,
  nextCatStyle,
  parseCatHat,
  parseCatStyle,
  pickRandomCatHat,
  pickRandomCatStyle,
  resolveMascotSettings,
} from "./cat-mascot.tsx";
import { ConfirmCard, type PendingConfirmation } from "./confirm-card.tsx";
import type { Session } from "./session.ts";
import { ShlexError, shlexSplit } from "./shlex.ts";
import { formatElapsed, TaskManager, type TaskRecord } from "./tasks.ts";

const PAGE_SIZE = 8;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const QUICK_BAR_CMDS: readonly { cmd: string; label: string }[] = [
  { cmd: "skills scan", label: "skills scan" },
  { cmd: "skills unify check", label: "unify" },
  { cmd: "agent mcp", label: "mcp" },
  { cmd: "agent rules", label: "rules" },
  { cmd: "security ports", label: "ports" },
  { cmd: "mac containers", label: "containers" },
  { cmd: "mac disk", label: "disk" },
  { cmd: "git overview", label: "git" },
];

function printWelcomeHeader(statusText: string | null, cwd: string): void {
  const white = (s: string) => `\x1b[1;38;2;248;250;252m${s}\x1b[0m`;
  const slate = (s: string) => `\x1b[38;2;148;163;184m${s}\x1b[0m`;
  const muted = (s: string) => `\x1b[38;2;100;116;139m${s}\x1b[0m`;
  const border = (s: string) => `\x1b[38;2;51;65;85m${s}\x1b[0m`;
  const sky = (s: string) => `\x1b[1;38;2;56;189;248m${s}\x1b[0m`;
  const indigo = (s: string) => `\x1b[1;38;2;129;140;248m${s}\x1b[0m`;

  const barW = Math.min(68, Math.max(36, (process.stdout.columns || 80) - 6));
  const lines = [
    "",
    `  ${sky("╭──╮")}  ${white("DevKit")} ${slate(`v${VERSION}`)}  ${muted("·")}  ${slate("多 Agent 安全与开发工作站中控台")}`,
    `  ${indigo("╰")}${sky("❯")}${white("_")}${indigo("╯")}  ${muted(tildePath(cwd))}`,
    `  ${border("─".repeat(barW))}`,
  ];
  if (statusText) {
    lines.push(`  ${muted(statusText)}`);
  }
  lines.push("");
  process.stdout.write(`${lines.join("\n")}\n`);
}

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
  // Keep 4-column safety margin (same SAFETY_MARGIN as Claude Code) so CJK/box
  // width differences never cause a single row to wrap in macOS Terminal.app.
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
  const [runningTasks, setRunningTasks] = useState<TaskRecord[]>([]);
  const [recentReports, setRecentReports] = useState<SessionReport[]>([]);
  const [currentCwd, setCurrentCwd] = useState(cwd);
  const [cwdSwitched, setCwdSwitched] = useState(false);
  const prevCwdRef = useRef(cwd);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [quickIdx, setQuickIdx] = useState(-1); // >= 0 when cycling horizontal quick-bar via ←/→
  const [moodOverride, setMoodOverride] = useState<CatMood | null>(null);
  const [mascotEnabled, setMascotEnabled] = useState(initialMascot.enabled);
  const [catStyle, setCatStyle] = useState(initialMascot.style);
  const [catHat, setCatHat] = useState(initialMascot.hat);
  const [petStartTick, setPetStartTick] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const lastEscAtRef = useRef(0);
  const lastActivityAtRef = useRef(Date.now());
  const lastFinishedTaskIdRef = useRef<string | null>(null);
  const moodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashMood = useCallback((m: CatMood) => {
    setMoodOverride(m);
    if (moodTimerRef.current) clearTimeout(moodTimerRef.current);
    moodTimerRef.current = setTimeout(() => setMoodOverride(null), 3500);
  }, []);
  useEffect(
    () => () => {
      if (moodTimerRef.current) clearTimeout(moodTimerRef.current);
    },
    [],
  );

  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback(
    (tone: "ok" | "warn" | "err", text: string) => {
      setNotice({ tone, text });
      flashMood(tone === "ok" ? "happy" : tone === "warn" ? "warn" : "error");
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => setNotice(null), 4500);
    },
    [flashMood],
  );
  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  const prevSelectedKeyRef = useRef<string | null>(null);
  const historyRef = useRef<string[]>([...initialHistory]);
  const [histPos, setHistPos] = useState(-1);
  const savedBufRef = useRef("");

  // Subscribe to background TaskManager updates and print completed outputs cleanly into scrollback.
  useEffect(() => {
    const tm = taskManagerRef.current;
    const unsub = tm.subscribe((task, event) => {
      setRunningTasks([...tm.running()]);
      if (event === "finish") {
        lastActivityAtRef.current = Date.now();
        lastFinishedTaskIdRef.current = task.id;
        flashMood(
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
      }
    });
    return () => {
      unsub();
      tm.cancelAll();
    };
  }, [writeScrollback, flashMood]);

  // Snappy 260ms cadence while tasks sprint, calm 550ms when idle/typing.
  const tickMs = runningTasks.length > 0 ? 260 : 550;
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), tickMs);
    return () => clearInterval(id);
  }, [tickMs]);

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
      showNotice(
        "warn",
        target ? `已请求取消任务 ${target.id} (${target.command})` : "当前没有运行中的任务",
      );
      return;
    }
    if (sub === "show") {
      const targetId = words[2] ?? lastFinishedTaskIdRef.current;
      const t = targetId ? tm.get(targetId) : undefined;
      if (!t) {
        showNotice("err", targetId ? `未找到任务 ${targetId}` : "尚无已完成的任务可展开");
        return;
      }
      writeScrollback(`${formatTaskBlock(t, { collapse: false })}\n\n`);
      return;
    }
    const all = tm.list();
    if (all.length === 0) {
      showNotice("warn", "本次会话暂无后台任务记录");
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
      showNotice("warn", "请输入命令名，或直接输入 / 浏览全部命令");
      return;
    }

    const commandBody = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;

    let words: string[];
    try {
      words = shlexSplit(commandBody);
    } catch (e) {
      if (e instanceof ShlexError) {
        showNotice("err", "引号或转义未完成");
        return;
      }
      throw e;
    }

    if (words[0] === "tasks") {
      handleTasksBuiltin(words);
      return;
    }

    if (words[0] === "pet") {
      setPetStartTick(tick);
      flashMood("purring");
      setNotice({ tone: "ok", text: "咪呜~ ♥" });
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => setNotice(null), 3500);
      return;
    }

    if (words[0] === "cat") {
      const sub = words[1]?.toLowerCase();
      if (!sub) {
        const next = nextCatStyle(catStyle);
        setMascotEnabled(true);
        setCatStyle(next);
        showNotice(
          "ok",
          `小猫皮肤：${CAT_STYLE_LABELS[next]} (${next}) · 帽子：${CAT_HAT_LABELS[catHat]}`,
        );
        return;
      }
      if (sub === "off" || sub === "hide") {
        setMascotEnabled(false);
        showNotice(
          "warn",
          "已隐藏小猫（输入 cat on 重新显示，或配置 ~/.config/devkit/config.toml）",
        );
        return;
      }
      if (sub === "on" || sub === "show") {
        setMascotEnabled(true);
        showNotice("ok", `已显示小猫：${CAT_STYLE_LABELS[catStyle]} (${catStyle})`);
        return;
      }
      if (sub === "random") {
        const nextS = pickRandomCatStyle();
        const nextH = pickRandomCatHat();
        setMascotEnabled(true);
        setCatStyle(nextS);
        setCatHat(nextH);
        showNotice("ok", `已随机抽取：${CAT_STYLE_LABELS[nextS]} + ${CAT_HAT_LABELS[nextH]}`);
        return;
      }
      if (sub === "hat") {
        const arg = words[2]?.toLowerCase();
        const nextH = !arg
          ? nextCatHat(catHat)
          : arg === "random"
            ? pickRandomCatHat()
            : parseCatHat(arg);
        if (!nextH) {
          showNotice(
            "err",
            "未知帽子 · 可选：none · crown · tophat · halo · wizard · beanie · propeller · random",
          );
          return;
        }
        setMascotEnabled(true);
        setCatHat(nextH);
        showNotice("ok", `小猫帽子：${CAT_HAT_LABELS[nextH]} (${nextH})`);
        return;
      }
      if (sub === "status") {
        showNotice(
          "ok",
          `小猫：${mascotEnabled ? "开" : "关"} · 皮肤 ${CAT_STYLE_LABELS[catStyle]}(${catStyle}) · 帽子 ${CAT_HAT_LABELS[catHat]}(${catHat}) · ${Math.round(initialMascot.sleepMs / 1000)}s入睡`,
        );
        return;
      }
      const parsed = parseCatStyle(sub);
      if (parsed) {
        setMascotEnabled(true);
        setCatStyle(parsed);
        showNotice("ok", `小猫皮肤：${CAT_STYLE_LABELS[parsed]} (${parsed})`);
        return;
      }
      showNotice(
        "err",
        "用法：cat [chibi|drape|sit|classic|1-4|random] · cat hat [crown|halo|wizard|none] · cat on|off",
      );
      return;
    }

    if (words[0] === "pwd") {
      showNotice("ok", `当前工作目录: ${tildePath(currentCwd)}`);
      return;
    }

    if (words[0] === "cd") {
      const rawTarget = words[1] ?? homedir();
      const targetPath =
        rawTarget === "-" ? prevCwdRef.current : resolve(currentCwd, expandUser(rawTarget));
      if (!isDir(targetPath)) {
        showNotice("err", `目录不存在: ${rawTarget}`);
        return;
      }
      try {
        const real = realpathSync(targetPath);
        process.chdir(real);
        prevCwdRef.current = currentCwd;
        setCurrentCwd(real);
        setCwdSwitched(true);
        showNotice("ok", `工作目录已切换至 ${tildePath(real)}（报告默认输出至此）`);
      } catch {
        showNotice("err", `无法切换目录: ${rawTarget}`);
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
          showNotice("warn", `未找到编号 ${arg} 的报告（共 ${recentReports.length} 份）`);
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
        showNotice(res.code === 0 ? "ok" : "warn", raw);
      }
      return;
    }

    if (commandBody === "back") {
      session.module = [];
      setModulePath([]);
      showNotice("ok", "已返回根层");
      return;
    }

    if (commandBody === "" || commandBody === "help") {
      const res = await executeCaptured(registry, [...session.module, "--help"]);
      writeScrollback(`${res.stdout}\n`);
      return;
    }

    if (!words.length || words[0]!.startsWith("-")) {
      showNotice("warn", "请输入完整命令");
      return;
    }

    // Enter module scope if user typed a bare group name like `/skills`
    if (!session.module.length && words.length === 1) {
      const child = registry.root.children.get(words[0]!);
      if (child?.children.size) {
        session.module = words;
        setModulePath([...words]);
        showNotice("ok", `已进入 /${words[0]}（输入 / 查看子命令，/back 返回）`);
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
      showNotice(
        "err",
        best
          ? `未识别 "${trimmed}"，试试 ${best}（或输入 / 浏览）`
          : `未识别命令 "${trimmed}" · 按 ←→ 选快捷命令或输入 / 浏览`,
      );
      return;
    }

    // Mutating (`requiresYes`) commands run through the unified `authorize()` gate
    // with an inline Claude-Code-style Ink authorization card (no terminal flicker,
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
        showNotice("warn", res.stderr.replace(/^ERROR:\s*/, "").trim());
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
      flashMood(res.code === 0 ? "happy" : res.code === 1 || res.code === 3 ? "warn" : "error");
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
    setRunningTasks([...tm.running()]);
  };

  useInput((input, key) => {
    lastActivityAtRef.current = Date.now();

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
        showNotice("warn", "再按一次 Esc 退出工作台");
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
      setNotice(null);
      setMoodOverride(null);
      setHistPos(-1);
      setQuickIdx(-1);
      setBuf((b) => b.slice(0, cursor) + input + b.slice(cursor));
      setCursor((c) => c + input.length);
      setDismissed(false);
      setNavigated(false);
    }
  });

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
  const spin = SPINNER[tick % SPINNER.length]!;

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
    (isCatSkinPicker ? parseCatStyle(highlightedCatParts[1]) : null) ?? catStyle;
  const displayCatHat = (isCatHatPicker ? parseCatHat(highlightedCatParts[2]) : null) ?? catHat;

  const isSleeping =
    runningTasks.length === 0 &&
    buf.length === 0 &&
    !moodOverride &&
    Date.now() - lastActivityAtRef.current >= initialMascot.sleepMs;
  const catMood: CatMood =
    pendingConfirm !== null
      ? "warn"
      : runningTasks.length > 0
        ? "working"
        : isCatPicker
          ? "idle"
          : (moodOverride ?? (buf.length > 0 ? "typing" : isSleeping ? "resting" : "idle"));
  const petFrame =
    petStartTick !== null && tick - petStartTick >= 0 && tick - petStartTick < 5
      ? tick - petStartTick
      : undefined;
  const catBoxW = CAT_STAGE_WIDTH + 2;
  const showCat =
    (mascotEnabled || isCatPicker) &&
    cols >= 78 &&
    (visibleItems.length === 0 || isCatPicker || pendingConfirm !== null);
  const showMiniCat = mascotEnabled && cols < 78 && visibleItems.length === 0 && !pendingConfirm;
  const mainWidth = showCat ? cols - catBoxW : cols;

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
                <Text key={t.id} wrap="truncate-end">
                  <Text color="#38BDF8">{spin} </Text>
                  <Text color="#F8FAFC" bold>
                    {idPrefix}
                    {t.command}
                  </Text>{" "}
                  <Text color="#38BDF8">进行中</Text>
                  {compact ? <Text color="#94A3B8"> · {compact}</Text> : null}{" "}
                  <Text color="#64748B">({formatElapsed(t.startedAt)})</Text>
                </Text>
              );
            })}
          </Box>
        )}

        {/* Subtle Claude-Code-style History X/Y bar while stepping with ↑/↓ */}
        {histPos >= 0 && historyRef.current.length > 0 && (
          <Box paddingLeft={2} paddingRight={1}>
            <Text color="#475569">
              ──{" "}
              <Text color="#94A3B8">
                History {historyRef.current.length - histPos}/{historyRef.current.length}
              </Text>{" "}
              {"─".repeat(Math.max(12, Math.min(72, mainWidth - 22)))}
            </Text>
          </Box>
        )}

        {/* Inline Claude-Code-style authorization card when a mutating command awaits `yes` */}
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
                          {paddedName}
                        </Text>
                        <Text color="#94A3B8">{mainDesc}</Text>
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
                ) : buf.length === 0 && quickIdx >= 0 ? (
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
                        <CatMiniFace mood={catMood} tick={tick} />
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
            tick={tick}
            style={displayCatStyle}
            hat={displayCatHat}
            petFrame={petFrame}
          />
        </Box>
      )}
    </Box>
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
