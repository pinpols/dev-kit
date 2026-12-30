/**
 * Suggestion building, built-in command handlers (`tasks`, `cd`, `pwd`, `open`,
 * `back`, `help`), and command submission (inline ConfirmCard + TaskManager)
 * extracted from `ink-workbench.tsx`.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { executeCaptured } from "../cli/dispatch.ts";
import { parse } from "../cli/parse.ts";
import type { Registry } from "../cli/registry.ts";
import { expandUser } from "../core/config.ts";
import { isDir } from "../core/fs.ts";
import { UsageError } from "../core/result.ts";
import { recordCommandUsage } from "../core/usage.ts";
import { formatTaskBlock, formatTaskList, type SessionReport } from "../ui/task-block.ts";
import { tildePath } from "../ui/theme.ts";
import { workbenchSuggestions } from "./candidates.ts";
import type { PendingConfirmation } from "./confirm-card.tsx";
import { isAllowedHistoryCommand, type Session } from "./session.ts";
import { ShlexError, shlexSplit } from "./shlex.ts";
import type { TaskManager, TaskRecord } from "./tasks.ts";
import type { MascotApi } from "./use-mascot.ts";

export function buildSuggestions(params: {
  registry: Registry;
  modulePath: string[];
  buf: string;
  cursor: number;
  dismissed: boolean;
  histPos: number;
  usageScores: Map<string, number>;
  recentReports: SessionReport[];
}): { prefixLen: number; items: Array<[string, string]> } {
  const { registry, modulePath, buf, cursor, dismissed, histPos, usageScores, recentReports } =
    params;
  if (dismissed || histPos >= 0 || !buf.trim()) {
    return { prefixLen: 0, items: [] };
  }
  const head = buf.slice(0, cursor);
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
}

export function handleTasksBuiltin(params: {
  tm: TaskManager;
  words: string[];
  lastFinishedTaskId: string | null;
  showNotice: MascotApi["showNotice"];
  writeScrollback: (text: string) => void;
}): void {
  const { tm, words, lastFinishedTaskId, showNotice, writeScrollback } = params;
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
    const targetId = words[2] ?? lastFinishedTaskId;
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
}

export interface SubmitContext {
  registry: Registry;
  session: Session;
  dbPath: string;
  tm: TaskManager;
  mascot: MascotApi;
  currentCwd: string;
  cwdSwitched: boolean;
  prevCwdRef: { current: string };
  lastFinishedTaskId: string | null;
  recentReports: SessionReport[];
  usageScores: Map<string, number>;
  resetInput: () => void;
  exit: () => void;
  setModulePath: (path: string[]) => void;
  setCurrentCwd: (dir: string) => void;
  setCwdSwitched: (switched: boolean) => void;
  setConfirmBuf: (next: string) => void;
  setPendingConfirm: (next: PendingConfirmation | null) => void;
  remember: (line: string) => void;
  incrementUsage: (cmdId: string) => void;
  refreshRunningTasks: () => void;
  writeScrollback: (text: string) => void;
}

/**
 * Distinguish a parameter error on a known command (e.g. `/skills scan --jobs abc`)
 * from an unknown command so the workbench shows an actionable correction notice
 * instead of falsely saying "未识别命令".
 */
export function diagnoseParseFailure(
  registry: Registry,
  modulePath: string[],
  trimmed: string,
  argv: string[],
  err: unknown,
  usageScores: Map<string, number>,
): string {
  let node = registry.root;
  let matchedLeaf = false;
  for (const tok of argv) {
    if (tok.startsWith("-")) break;
    const child = node.children.get(tok);
    if (!child) break;
    node = child;
    if (node.spec) {
      matchedLeaf = true;
      break;
    }
  }
  if (matchedLeaf && err instanceof UsageError) {
    const diag = err.diagnostic;
    if (diag) {
      const target = diag.option ? `${diag.option} ` : "";
      const detail = diag.expected ?? err.message;
      const hint = diag.suggestion ? `（示例: ${diag.suggestion}）` : "";
      return `${target}${detail}${hint} · 按 Tab 查看可用参数`;
    }
    return `${err.message} · 按 Tab 查看可用参数`;
  }
  const [, near] = workbenchSuggestions(registry, modulePath, trimmed, usageScores);
  const best = [...near.keys()][0];
  return best
    ? `未识别 "${trimmed}"，试试 ${best}（或输入 / 浏览）`
    : `未识别命令 "${trimmed}" · 按 ←→ 选快捷命令或输入 / 浏览`;
}

export async function submitWorkbenchCommand(rawLine: string, ctx: SubmitContext): Promise<void> {
  const {
    registry,
    session,
    dbPath,
    tm,
    mascot,
    currentCwd,
    cwdSwitched,
    prevCwdRef,
    lastFinishedTaskId,
    recentReports,
    usageScores,
    resetInput,
    exit,
    setModulePath,
    setCurrentCwd,
    setCwdSwitched,
    setConfirmBuf,
    setPendingConfirm,
    remember,
    incrementUsage,
    refreshRunningTasks,
    writeScrollback,
  } = ctx;

  const trimmed = rawLine.trim();
  if (!trimmed) {
    resetInput();
    return;
  }

  if (trimmed === "/exit" || trimmed === "exit") {
    resetInput();
    tm.cancelAll();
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
      // Preserve input so the user can close the quote in place.
      mascot.showNotice("err", "引号或转义未完成，请补全后重试");
      return;
    }
    throw e;
  }

  if (words[0] === "tasks") {
    resetInput();
    handleTasksBuiltin({
      tm,
      words,
      lastFinishedTaskId,
      showNotice: mascot.showNotice,
      writeScrollback,
    });
    return;
  }

  if (mascot.handleCommand(words)) {
    resetInput();
    return;
  }

  if (words[0] === "pwd") {
    resetInput();
    mascot.showNotice("ok", `当前工作目录: ${tildePath(currentCwd)}`);
    return;
  }

  if (words[0] === "cd") {
    resetInput();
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
    resetInput();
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
    resetInput();
    session.module = [];
    setModulePath([]);
    mascot.showNotice("ok", "已返回根层");
    return;
  }

  if (commandBody === "" || commandBody === "help") {
    resetInput();
    const res = await executeCaptured(registry, [...session.module, "--help"]);
    writeScrollback(`${res.stdout}\n`);
    return;
  }

  if (!words.length || words[0]!.startsWith("-")) {
    mascot.showNotice("warn", "请输入完整命令");
    return;
  }

  if (!session.module.length && words.length === 1) {
    const child = registry.root.children.get(words[0]!);
    if (child?.children.size) {
      resetInput();
      session.module = words;
      setModulePath([...words]);
      mascot.showNotice("ok", `已进入 /${words[0]}（输入 / 查看子命令，/back 返回）`);
      return;
    }
  }

  const argv = [...session.module, ...words];
  const wantsReport = argv.includes("--report") || argv.includes("--report-format");
  const hasOutputDir = argv.some((a) => a === "--output-dir" || a.startsWith("--output-dir="));
  if (cwdSwitched && wantsReport && !hasOutputDir) {
    argv.push("--output-dir", currentCwd);
  }

  let isMutating = false;
  let normalizedCmdId: string | null = null;
  try {
    const parsed = parse(registry, argv);
    if (parsed.kind === "args") {
      normalizedCmdId = `/${parsed.spec.path.join(" ")}`;
      if (parsed.spec.requiresYes) isMutating = true;
    }
  } catch (err) {
    // Keep input & cursor intact so the user can correct the parameter in place.
    mascot.showNotice(
      "err",
      diagnoseParseFailure(registry, session.module, trimmed, argv, err, usageScores),
    );
    return;
  }
  resetInput();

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

  tm.start(trimmed, argv, async ({ signal, progress, updateStages }) => {
    const res = await executeCaptured(registry, argv, { signal, progress, onStages: updateStages });
    const allowedHistory = isAllowedHistoryCommand(argv, res.code);
    if (allowedHistory) {
      remember(allowedHistory.slice(1));
    }
    if (normalizedCmdId && (res.code === 0 || res.code === 1 || res.code === 3)) {
      recordCommandUsage(dbPath, normalizedCmdId, { bypassDebounce: true });
      incrementUsage(normalizedCmdId);
    }
    return { code: res.code, stdout: res.stdout, stderr: res.stderr, reports: res.reports };
  });
  refreshRunningTasks();
}
