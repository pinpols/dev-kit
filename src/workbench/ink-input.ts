/**
 * Keyboard input state machine for the inline Ink workbench.
 * Extracted from `ink-workbench.tsx` so key routing can be reviewed on its own.
 */
import { useInput } from "ink";
import { useRef } from "react";
import { parse } from "../cli/parse.ts";
import type { Registry } from "../cli/registry.ts";
import type { PendingConfirmation } from "./confirm-card.tsx";
import { deriveInputMode, planEscapeAction } from "./input-mode.ts";
import { shlexSplit } from "./shlex.ts";
import type { TaskManager, TaskRecord } from "./tasks.ts";
import { QUICK_BAR_CMDS } from "./ui-constants.ts";
import type { MascotApi } from "./use-mascot.ts";
import { printWelcomeHeader } from "./workbench-view.tsx";

export interface WorkbenchInputContext {
  registry: Registry;
  modulePath: string[];
  initialStatus: string | null;
  cwd: string;
  tm: TaskManager;
  mascot: MascotApi;
  runningTasks: TaskRecord[];
  buf: string;
  bufRef: { current: string };
  cursor: number;
  items: Array<[string, string]>;
  selected: number;
  navigated: boolean;
  dismissed: boolean;
  histPos: number;
  historyRef: { current: string[] };
  savedBufRef: { current: string };
  prevSelectedKeyRef: { current: string | null };
  quickIdx: number;
  showQuickBar: boolean;
  lastEscAtRef: { current: number };
  pendingConfirm: PendingConfirmation | null;
  confirmBuf: string;
  searchMode: boolean;
  searchMatches: string[];
  searchIdx: number;
  searchDraftRef: { current: string };
  setBuf: (next: string | ((prev: string) => string)) => void;
  setCursor: (next: number | ((prev: number) => number)) => void;
  setSelected: (next: number) => void;
  setNavigated: (next: boolean) => void;
  setDismissed: (next: boolean) => void;
  setHistPos: (next: number) => void;
  setQuickIdx: (next: number | ((prev: number) => number)) => void;
  setConfirmBuf: (next: string | ((prev: string) => string)) => void;
  setSearchMode: (next: boolean) => void;
  setSearchQuery: (next: string | ((prev: string) => string)) => void;
  setSearchIdx: (next: number | ((prev: number) => number)) => void;
  selectIndex: (idx: number) => void;
  applyCandidate: (idx: number) => void;
  submitCommand: (line: string) => Promise<void>;
  showLatestTask: () => void;
  suspendTerminal: (fn: () => void) => Promise<void>;
  exit: () => void;
}

export function useWorkbenchInput(ctx: WorkbenchInputContext): void {
  const cursorRef = useRef(ctx.cursor);
  cursorRef.current = ctx.cursor;

  useInput((input, key) => {
    const {
      registry,
      modulePath,
      initialStatus,
      cwd,
      tm,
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
      showQuickBar,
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
      showLatestTask,
      suspendTerminal,
      exit,
    } = ctx;

    // Keep bufRef and cursorRef synchronously up-to-date across rapid key bursts
    // (e.g. Ctrl-U + "/exit" + Enter arriving before React commits intermediate renders).
    const setLine = (nextBuf: string, nextCursor: number) => {
      bufRef.current = nextBuf;
      cursorRef.current = nextCursor;
      setBuf(nextBuf);
      setCursor(nextCursor);
    };

    mascot.markActivity();

    // Isolated zero-history input handler while inline ConfirmCard is active.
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
      if (bufRef.current.length > 0 || histPos >= 0) {
        setLine("", 0);
        setSelected(0);
        setHistPos(-1);
        setQuickIdx(-1);
        prevSelectedKeyRef.current = null;
        setNavigated(false);
        setDismissed(false);
      } else if (runningTasks.length > 0) {
        tm.cancel();
      }
      return;
    }

    if (key.ctrl && input === "d") {
      if (bufRef.current.length === 0) {
        tm.cancelAll();
        exit();
      }
      return;
    }

    if (key.ctrl && input === "o") {
      showLatestTask();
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
      const mode = deriveInputMode({
        pendingConfirmSummary: null,
        searchMode,
        searchQuery: "",
        searchIdx,
        suggestionCount: items.length,
        selectedSuggestion: selected,
        dismissed,
        quickIdx,
        bufLen: bufRef.current.length,
      });
      const action = planEscapeAction({
        mode,
        bufLen: bufRef.current.length,
        histPos,
        quickIdx,
        runningTaskCount: runningTasks.length,
        lastEscAt: lastEscAtRef.current,
        now: Date.now(),
      });
      if (action === "dismiss_suggestions") {
        setDismissed(true);
        setNavigated(false);
        return;
      }
      if (action === "clear_input") {
        setLine("", 0);
        setHistPos(-1);
        setQuickIdx(-1);
        setDismissed(false);
        setNavigated(false);
        return;
      }
      if (action === "cancel_task") {
        tm.cancel();
        return;
      }
      if (action === "exit") {
        tm.cancelAll();
        exit();
      } else if (action === "arm_exit") {
        lastEscAtRef.current = Date.now();
        mascot.showNotice("warn", "再按一次 Esc 退出工作台");
      }
      return;
    }

    if (key.tab) {
      if (items.length > 0) {
        applyCandidate(selected);
      } else if (showQuickBar && buf.length === 0 && quickIdx >= 0) {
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
      if (showQuickBar && liveBuf.length === 0 && quickIdx >= 0) {
        const picked = QUICK_BAR_CMDS[quickIdx];
        if (picked) {
          const next = `${picked.cmd} `;
          setBuf(next);
          setCursor(next.length);
          setQuickIdx(-1);
        }
        return;
      }
      if (items.length > 0 && liveBuf === buf) {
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
        if (showQuickBar) {
          setQuickIdx((i) => (i <= 0 ? QUICK_BAR_CMDS.length - 1 : i - 1));
        }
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
        if (showQuickBar) {
          setQuickIdx((i) => (i + 1) % QUICK_BAR_CMDS.length);
        }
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
      const liveBuf = bufRef.current;
      const liveCursor = cursorRef.current;
      setLine(liveBuf.slice(liveCursor), 0);
      setHistPos(-1);
      setDismissed(false);
      setNavigated(false);
      return;
    }

    if (key.backspace || key.delete) {
      const liveBuf = bufRef.current;
      const liveCursor = cursorRef.current;
      if (liveCursor > 0) {
        const before = [...liveBuf.slice(0, liveCursor)];
        before.pop();
        const nb = before.join("");
        setLine(nb + liveBuf.slice(liveCursor), nb.length);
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
      const liveBuf = bufRef.current;
      const liveCursor = cursorRef.current;
      setLine(
        liveBuf.slice(0, liveCursor) + input + liveBuf.slice(liveCursor),
        liveCursor + input.length,
      );
      setDismissed(false);
      setNavigated(false);
    }
  });
}
