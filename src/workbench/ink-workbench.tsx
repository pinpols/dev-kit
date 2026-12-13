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
import { extname, resolve } from "node:path";
import { Box, render, Text, useApp, useInput, useStdout, useWindowSize } from "ink";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { executeCaptured } from "../cli/dispatch.ts";
import { parse } from "../cli/parse.ts";
import type { Registry } from "../cli/registry.ts";
import { expandUser, loadConfig } from "../core/config.ts";
import { isDir } from "../core/fs.ts";
import { describe, latest } from "../core/summary.ts";
import { loadRecentCommands, loadUsageScores, recordCommandUsage } from "../core/usage.ts";
import { fitVisible, stripAnsi, tildePath } from "../ui/theme.ts";
import { VERSION } from "../version.ts";
import { workbenchSuggestions } from "./candidates.ts";
import type { Session } from "./session.ts";
import { ShlexError, shlexSplit } from "./shlex.ts";
import { formatElapsed, TaskManager, type TaskRecord } from "./tasks.ts";

interface SessionReport {
  taskId: string;
  command: string;
  path: string;
  format: string;
}

function extractReportPaths(stdout: string): string[] {
  const found: string[] = [];
  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const m = rawLine.match(/📄\s+(\S+)/);
    if (m?.[1]) {
      found.push(expandUser(m[1]));
    }
  }
  return found;
}

function formatFromPath(path: string): string {
  const ext = extname(path).toLowerCase();
  if (ext === ".html") return "HTML";
  if (ext === ".md") return "MD";
  if (ext === ".csv") return "CSV";
  return "FILE";
}

const PAGE_SIZE = 8;
const COLLAPSE_THRESHOLD = 16;
const COLLAPSE_HEAD = 10;
const COLLAPSE_TAIL = 4;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
// Claude-Code Buddy style idle sequence: calm rest, occasional ear wiggle, rare blink.
const IDLE_SEQ = [0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0] as const;

type CatMood = "idle" | "working" | "happy" | "warn" | "error";

function CatMascot({ mood, tick }: { mood: CatMood; tick: number }) {
  let ears = " /\\___/\\ ";
  let face: React.ReactNode = (
    <Text>
      <Text color="#F59E0B">(</Text> <Text color="#FEF3C7">◕</Text> <Text color="#FB7185">ᴥ</Text>{" "}
      <Text color="#FEF3C7">◕</Text> <Text color="#F59E0B">)</Text>
    </Text>
  );
  let paws: React.ReactNode = (
    <Text>
      <Text color="#F59E0B"> ╰─</Text>
      <Text color="#38BDF8">═══</Text>
      <Text color="#F59E0B">─╯ </Text>
    </Text>
  );
  let earColor = "#F59E0B";

  if (mood === "working") {
    const step = tick % 4;
    ears = step % 2 === 0 ? " /\\___/\\ " : " ╱\\___/╲ ";
    const eyeL = step === 1 ? "◐" : step === 3 ? "◑" : "◕";
    const eyeR = step === 1 ? "◐" : step === 3 ? "◑" : "◕";
    face = (
      <Text>
        <Text color="#F59E0B">(</Text> <Text color="#38BDF8">{eyeL}</Text>{" "}
        <Text color="#FB7185">ᴥ</Text> <Text color="#38BDF8">{eyeR}</Text>{" "}
        <Text color="#F59E0B">)</Text>
      </Text>
    );
    const keys = step % 2 === 0 ? "▪═▪" : "═▪═";
    paws = (
      <Text>
        <Text color="#F59E0B"> ╰─</Text>
        <Text color="#38BDF8" bold>
          {keys}
        </Text>
        <Text color="#F59E0B">─╯ </Text>
      </Text>
    );
  } else if (mood === "happy") {
    earColor = "#34D399";
    ears = " /\\___/\\ ";
    face = (
      <Text>
        <Text color="#34D399">(</Text> <Text color="#FEF3C7">^</Text> <Text color="#FB7185">ᴥ</Text>{" "}
        <Text color="#FEF3C7">^</Text> <Text color="#34D399">)</Text>
      </Text>
    );
    paws = (
      <Text>
        <Text color="#34D399"> ╰─</Text>
        <Text color="#34D399">✦✓✦</Text>
        <Text color="#34D399">─╯ </Text>
      </Text>
    );
  } else if (mood === "warn") {
    earColor = "#FBBF24";
    ears = " ╱\\___/╲ ";
    face = (
      <Text>
        <Text color="#FBBF24">(</Text> <Text color="#FBBF24">◉</Text> <Text color="#FB7185">ᴥ</Text>{" "}
        <Text color="#FBBF24">◉</Text> <Text color="#FBBF24">)</Text>
      </Text>
    );
    paws = (
      <Text>
        <Text color="#FBBF24"> ╰─</Text>
        <Text color="#FBBF24">═!═</Text>
        <Text color="#FBBF24">─╯ </Text>
      </Text>
    );
  } else if (mood === "error") {
    earColor = "#F43F5E";
    ears = " /\\___/\\ ";
    face = (
      <Text>
        <Text color="#F43F5E">(</Text> <Text color="#F43F5E">×</Text> <Text color="#FB7185">ᴥ</Text>{" "}
        <Text color="#F43F5E">×</Text> <Text color="#F43F5E">)</Text>
      </Text>
    );
    paws = (
      <Text>
        <Text color="#F43F5E"> ╰─</Text>
        <Text color="#F43F5E">═✕═</Text>
        <Text color="#F43F5E">─╯ </Text>
      </Text>
    );
  } else {
    const frame = IDLE_SEQ[tick % IDLE_SEQ.length]!;
    if (frame === 1) ears = " ╱\\___/╲ ";
    if (frame === 2) {
      face = (
        <Text>
          <Text color="#F59E0B">(</Text> <Text color="#FEF3C7">-</Text>{" "}
          <Text color="#FB7185">ᴥ</Text> <Text color="#FEF3C7">-</Text>{" "}
          <Text color="#F59E0B">)</Text>
        </Text>
      );
    }
  }

  return (
    <Box flexDirection="column" alignItems="flex-end">
      <Text color={earColor} bold>
        {ears}
      </Text>
      {face}
      {paws}
    </Box>
  );
}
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
  const sky = (s: string) => `\x1b[38;2;56;189;248m${s}\x1b[0m`;

  const lines = [
    "",
    `  ${white("DevKit")} ${slate(`v${VERSION}`)}  ${muted("·")}  ${slate("多 Agent 安全与开发工作站中控台")}`,
    `  ${sky(tildePath(cwd))}`,
    "",
  ];
  if (statusText) {
    lines.push(`  ${muted(statusText)}`, "");
  }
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
}: {
  registry: Registry;
  session: Session;
  initialStatus: string | null;
  cwd: string;
  dbPath: string;
  initialUsage: Map<string, number>;
  initialHistory: string[];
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
  const [buf, setBuf] = useState("");
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [runningTasks, setRunningTasks] = useState<TaskRecord[]>([]);
  const [recentReports, setRecentReports] = useState<SessionReport[]>([]);
  const [currentCwd, setCurrentCwd] = useState(cwd);
  const [cwdSwitched, setCwdSwitched] = useState(false);
  const prevCwdRef = useRef(cwd);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [quickIdx, setQuickIdx] = useState(-1); // >= 0 when cycling horizontal quick-bar via ←/→
  const [moodOverride, setMoodOverride] = useState<CatMood | null>(null);
  const [tick, setTick] = useState(0);
  const lastEscAtRef = useRef(0);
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
  const showNotice = (tone: "ok" | "warn" | "err", text: string) => {
    setNotice({ tone, text });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 4500);
  };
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
        const dot =
          task.state === "done"
            ? "\x1b[38;2;52;211;153m●\x1b[0m"
            : task.state === "cancelled" || task.exitCode === 1 || task.exitCode === 3
              ? "\x1b[38;2;251;191;36m●\x1b[0m"
              : "\x1b[38;2;244;63;94m●\x1b[0m";
        const statusBadge =
          task.state === "done"
            ? "\x1b[38;2;52;211;153m✓ 完成\x1b[0m"
            : task.state === "cancelled"
              ? "\x1b[38;2;251;191;36m⊘ 已取消\x1b[0m"
              : task.exitCode === 1
                ? "\x1b[38;2;251;191;36m▲ 发现风险\x1b[0m"
                : task.exitCode === 3
                  ? "\x1b[38;2;251;191;36m▲ 部分不完整\x1b[0m"
                  : `\x1b[38;2;244;63;94m✕ 失败 (${task.exitCode ?? 2})\x1b[0m`;
        const elapsed = `\x1b[38;2;100;116;139m(${formatElapsed(task.startedAt, task.finishedAt)})\x1b[0m`;
        const header = `  ${dot} \x1b[1;38;2;248;250;252m${task.command}\x1b[0m  ${statusBadge}  ${elapsed}`;
        const parts = [header];
        const bodyRaw = [
          task.stdout.trimEnd(),
          task.stderr.trimEnd() ? `\x1b[38;2;244;63;94m${task.stderr.trimEnd()}\x1b[0m` : "",
        ]
          .filter(Boolean)
          .join("\n");
        if (bodyRaw) {
          const bodyLines = bodyRaw.split("\n");
          const connector = "\x1b[38;2;71;85;105m⎿\x1b[0m";
          const renderBodyLine = (line: string, first: boolean) =>
            first
              ? `  ${connector} ${line.trimStart()}`
              : `    ${line.startsWith("  ") ? line.slice(2) : line}`;

          if (bodyLines.length > COLLAPSE_THRESHOLD) {
            const hidden = bodyLines.length - COLLAPSE_HEAD - COLLAPSE_TAIL;
            bodyLines.slice(0, COLLAPSE_HEAD).forEach((l, idx) => {
              parts.push(renderBodyLine(l, idx === 0));
            });
            parts.push(
              `    \x1b[38;2;100;116;139m… 已折叠 ${hidden} 行 · 按 Ctrl+O 展开全部（或 tasks show ${task.id}）\x1b[0m`,
            );
            for (const l of bodyLines.slice(-COLLAPSE_TAIL)) {
              parts.push(renderBodyLine(l, false));
            }
          } else {
            bodyLines.forEach((l, idx) => {
              parts.push(renderBodyLine(l, idx === 0));
            });
          }
        }
        writeScrollback(`${parts.join("\n")}\n\n`);
      }
    });
    return () => {
      unsub();
      tm.cancelAll();
    };
  }, [writeScrollback, flashMood]);

  // Calm 500ms animation tick for the companion cat (blinking, typing paws, spinner).
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, []);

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
      const body = [
        `  \x1b[1;38;2;248;250;252m展开任务 ${t.id}\x1b[0m · ${t.command} · ${t.state} · ${formatElapsed(t.startedAt, t.finishedAt)}`,
        t.stdout.trimEnd() || "  (无输出)",
        t.stderr.trimEnd(),
      ]
        .filter(Boolean)
        .join("\n");
      writeScrollback(`${body}\n\n`);
      return;
    }
    const all = tm.list();
    if (all.length === 0) {
      showNotice("warn", "本次会话暂无后台任务记录");
      return;
    }
    const rows = all.map((t) => {
      const badge =
        t.state === "running"
          ? "\x1b[38;2;56;189;248m● RUNNING  \x1b[0m"
          : t.state === "done"
            ? "\x1b[38;2;52;211;153m✓ DONE     \x1b[0m"
            : t.state === "cancelled"
              ? "\x1b[38;2;251;191;36m⊘ CANCELLED\x1b[0m"
              : t.exitCode === 1
                ? "\x1b[38;2;251;191;36m▲ RISK     \x1b[0m"
                : t.exitCode === 3
                  ? "\x1b[38;2;251;191;36m▲ PARTIAL  \x1b[0m"
                  : "\x1b[38;2;244;63;94m✕ FAILED   \x1b[0m";
      const detail =
        t.state === "running"
          ? t.progress.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*/, "")
          : t.exitCode === 0
            ? "正常完成"
            : t.exitCode === 1
              ? "发现风险或警告"
              : t.exitCode === 3
                ? "部分不完整"
                : `退出码 ${t.exitCode ?? 2}`;
      return `  ${t.id.padEnd(4)} ${badge} ${t.command.padEnd(22)} ${formatElapsed(t.startedAt, t.finishedAt).padEnd(6)} \x1b[38;2;148;163;184m${detail}\x1b[0m`;
    });
    writeScrollback(
      `  \x1b[1;38;2;248;250;252m会话任务列表\x1b[0m \x1b[38;2;100;116;139m(tasks cancel [id] · tasks show <id>)\x1b[0m\n${rows.join("\n")}\n\n`,
    );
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
    const slashNormalized = `/${commandBody}`;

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
      showNotice("err", `无效命令或参数: ${trimmed}（输入 / 查看候选）`);
      return;
    }

    // Mutating (`requiresYes`) commands run synchronously with dedicated `yes` confirmation.
    if (isMutating) {
      setSyncBusy(true);
      try {
        await suspendTerminal(async () => {
          process.stdout.write(
            `\x1b[38;2;56;189;248m❯\x1b[0m \x1b[1;38;2;248;250;252m${trimmed}\x1b[0m\n`,
          );
          await session.execute(slashNormalized, remember, {
            quietExitCode: true,
            compactNav: true,
            confirm: async (operation) => {
              const { createInterface } = await import("node:readline");
              const rl = createInterface({
                input: process.stdin,
                output: process.stdout,
                terminal: true,
                historySize: 0,
              });
              try {
                const answer = await new Promise<string>((res) => {
                  let done = false;
                  rl.on("SIGINT", () => {
                    if (!done) {
                      done = true;
                      process.stderr.write("\n");
                      res("");
                    }
                  });
                  rl.on("close", () => {
                    if (!done) {
                      done = true;
                      res("");
                    }
                  });
                  rl.question(
                    `\x1b[38;2;251;191;36m▲\x1b[0m ${operation} · 输入 yes 确认 [默认取消] `,
                    (ans) => {
                      if (!done) {
                        done = true;
                        res(ans);
                      }
                    },
                  );
                });
                return answer.trim() === "yes";
              } finally {
                rl.close();
              }
            },
          });
          process.stdout.write("\n");
        });
      } finally {
        setSyncBusy(false);
      }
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

  useInput(
    (input, key) => {
      if (syncBusy) return;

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
        if (buf.length === 0 && quickIdx >= 0) {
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
          const trimmed = buf.trim();
          const body = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
          const head = body.split(/\s+/)[0] ?? "";
          let isExact = ["exit", "help", "back", "tasks", "open", "cd", "pwd"].includes(head);
          if (!isExact && body) {
            try {
              const words = shlexSplit(body);
              const parsed = parse(registry, [...modulePath, ...words]);
              if (parsed.kind === "args" || parsed.kind === "help" || parsed.kind === "version") {
                isExact = true;
              }
            } catch {}
          }
          // W1.6: if user navigated or hasn't finished typing an exact command,
          // Enter accepts the highlighted candidate into the buffer without executing.
          if (navigated || !isExact) {
            applyCandidate(selected);
            return;
          }
        }
        void submitCommand(buf);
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
        setHistPos(-1);
        setQuickIdx(-1);
        setBuf((b) => b.slice(0, cursor) + input + b.slice(cursor));
        setCursor((c) => c + input.length);
        setDismissed(false);
        setNavigated(false);
      }
    },
    { isActive: !syncBusy },
  );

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

  const catMood: CatMood = runningTasks.length > 0 ? "working" : (moodOverride ?? "idle");
  const showCat = cols >= 76 && visibleItems.length === 0;
  const mainWidth = showCat ? cols - 13 : cols;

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
              return (
                <Box key={name} width="100%" backgroundColor={isSel ? "#1E293B" : undefined}>
                  <Text wrap="truncate-end">
                    <Text color={isSel ? "#38BDF8" : "#64748B"}>{isSel ? "❯ " : "  "}</Text>
                    <Text color={isSel ? "#F8FAFC" : "#38BDF8"} bold={isSel}>
                      {paddedName}
                    </Text>
                    <Text color="#94A3B8">{desc}</Text>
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
              </Text>
            )}
          </Box>
        )}
      </Box>
      {showCat && (
        <Box width={13} justifyContent="flex-end" paddingRight={1}>
          <CatMascot mood={catMood} tick={tick} />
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
  try {
    dbPath = expandUser(loadConfig().storage!.db_path);
    data = latest(dbPath);
  } catch {
    data = { state: "unavailable" };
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
    />,
    { exitOnCtrlC: false, interactive: true, maxFps: 15 },
  );
  await instance.waitUntilExit();
  return 0;
}
