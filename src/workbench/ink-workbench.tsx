/**
 * Claude-Code-style interactive workbench powered by React + Ink (non-fullscreen).
 *
 * Design borrowed from Claude Code (`src/hooks/useTypeahead.tsx`, `src/ink/ink.tsx`):
 *   - Welcome header printed once before Ink mounts so short terminals never
 *     duplicate header lines into scrollback.
 *   - Ink manages only the compact input bar + scrollable candidate dropdown +
 *     status bar via Yoga Flexbox (`width="100%"`, zero manual ANSI clear).
 *   - Scrollable sliding window over ALL candidates (preserving selected item
 *     by key as the user types).
 *   - Commands execute inside `suspendTerminal()` with native stdout/stderr
 *     streaming, SIGINT cancellation, and clean exit-code reporting.
 */
import { Box, render, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Registry } from "../cli/registry.ts";
import { expandUser, loadConfig } from "../core/config.ts";
import { describe, latest } from "../core/summary.ts";
import { VERSION } from "../version.ts";
import { workbenchSuggestions } from "./candidates.ts";
import type { Session } from "./session.ts";

const PAGE_SIZE = 8;

function printWelcomeHeader(statusText: string, cwd: string): void {
  const amber = (s: string) => `\x1b[1;38;2;245;158;11m${s}\x1b[0m`;
  const cream = (s: string) => `\x1b[38;2;254;243;199m${s}\x1b[0m`;
  const pink = (s: string) => `\x1b[38;2;251;113;133m${s}\x1b[0m`;
  const white = (s: string) => `\x1b[1;38;2;248;250;252m${s}\x1b[0m`;
  const slate = (s: string) => `\x1b[38;2;148;163;184m${s}\x1b[0m`;
  const muted = (s: string) => `\x1b[38;2;100;116;139m${s}\x1b[0m`;
  const sky = (s: string) => `\x1b[38;2;56;189;248m${s}\x1b[0m`;

  const lines = [
    "",
    `  ${amber("/\\___/\\")}    ${white("DevKit")} ${slate(`v${VERSION}`)}`,
    ` ${amber("(")} ${cream("◕")} ${pink("ᴥ")} ${cream("◕")} ${amber(")")}   ${slate("本地工作台 · 默认离线 · 只读优先")}`,
    `  ${amber("╰─")}${sky("═══")}${amber("─╯")}    ${muted(cwd)}`,
    "",
    `  ${cream(statusText)}`,
    `  ${slate("输入")} ${sky("/")} ${slate("浏览命令与实时候选 ·")} ${sky("/doctor")} ${slate("环境体检 ·")} ${sky("/help")} ${slate("帮助")}`,
    "",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function WorkbenchApp({
  registry,
  session,
  initialStatus,
  cwd,
}: {
  registry: Registry;
  session: Session;
  initialStatus: string;
  cwd: string;
}) {
  const { exit, suspendTerminal } = useApp();
  const { columns } = useWindowSize();
  const cols = Math.max(40, columns || 80);

  const [modulePath, setModulePath] = useState<string[]>([...session.module]);
  const [buf, setBuf] = useState("");
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);

  const prevSelectedKeyRef = useRef<string | null>(null);
  const historyRef = useRef<string[]>([]);
  const histIdxRef = useRef(-1);
  const savedBufRef = useRef("");

  const { prefixLen, items } = useMemo(() => {
    if (dismissed || !buf.startsWith("/")) {
      return { prefixLen: 0, items: [] as Array<[string, string]> };
    }
    // Compute suggestions based on text up to cursor so mid-line edits work cleanly.
    const head = buf.slice(0, cursor);
    const [pLen, map] = workbenchSuggestions(registry, modulePath, head);
    return { prefixLen: pLen, items: [...map.entries()] };
  }, [registry, modulePath, buf, cursor, dismissed]);

  // Preserve selection by candidate key across filter changes (Claude Code pattern).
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

  const submitCommand = async (rawLine: string) => {
    const trimmed = rawLine.trim();
    setBuf("");
    setCursor(0);
    setSelected(0);
    prevSelectedKeyRef.current = null;
    setNavigated(false);
    setDismissed(false);
    histIdxRef.current = -1;
    if (!trimmed) return;
    if (trimmed === "/exit") {
      exit();
      return;
    }

    setBusy(true);
    let keep = true;
    try {
      await suspendTerminal(async () => {
        const prefix = modulePath.length
          ? `\x1b[1;38;2;248;250;252m${modulePath.join(" / ")}\x1b[0m `
          : "";
        process.stdout.write(
          `${prefix}\x1b[38;2;56;189;248m❯\x1b[0m \x1b[1;38;2;248;250;252m${trimmed}\x1b[0m\n`,
        );
        keep = await session.execute(trimmed, remember, {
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
      setModulePath([...session.module]);
      setBusy(false);
    }

    if (!keep) exit();
  };

  useInput(
    (input, key) => {
      if (busy) return;

      if (key.ctrl && input === "c") {
        setBuf("");
        setCursor(0);
        setSelected(0);
        prevSelectedKeyRef.current = null;
        setNavigated(false);
        setDismissed(false);
        return;
      }

      if (key.ctrl && input === "d") {
        if (buf.length === 0) exit();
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
        setDismissed(true);
        setNavigated(false);
        return;
      }

      if (key.tab) {
        if (items.length > 0) applyCandidate(selected);
        return;
      }

      if (key.return) {
        // W1.6 contract: selecting a navigated candidate fills it, NEVER executes directly.
        if (navigated && items.length > 0) {
          applyCandidate(selected);
          return;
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
        if (histIdxRef.current > 0) {
          histIdxRef.current -= 1;
          const next = hist[histIdxRef.current] ?? "";
          setBuf(next);
          setCursor(next.length);
        } else if (histIdxRef.current === 0) {
          histIdxRef.current = -1;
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
        if (hist.length > 0 && histIdxRef.current + 1 < hist.length) {
          if (histIdxRef.current === -1) savedBufRef.current = buf;
          histIdxRef.current += 1;
          const next = hist[histIdxRef.current] ?? "";
          setBuf(next);
          setCursor(next.length);
        }
        return;
      }

      if (key.leftArrow) {
        if (cursor > 0) {
          const chars = [...buf.slice(0, cursor)];
          chars.pop();
          setCursor(chars.join("").length);
        }
        return;
      }

      if (key.rightArrow) {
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
          setDismissed(false);
          setNavigated(false);
        }
        return;
      }

      if (input && !key.ctrl && !key.meta) {
        setBuf((b) => b.slice(0, cursor) + input + b.slice(cursor));
        setCursor((c) => c + input.length);
        setDismissed(false);
        setNavigated(false);
      }
    },
    { isActive: !busy },
  );

  const beforeCursor = buf.slice(0, cursor);
  const atCursor = [...buf.slice(cursor)][0] ?? " ";
  const afterCursor = buf.slice(cursor + (cursor < buf.length ? atCursor.length : 0));

  // Sliding window over all items so ↑/↓ reaches every single command & option.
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

  return (
    <Box flexDirection="column" width="100%">
      {/* Framed full-width input bar */}
      <Box
        width="100%"
        borderStyle="single"
        borderLeft={false}
        borderRight={false}
        borderColor="#475569"
        paddingX={1}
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
              <Text color="#64748B">输入 / 查看候选，/help 帮助，/exit 退出</Text>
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
        <Box flexDirection="column" width="100%" paddingX={1}>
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
              ↑↓ 选择 · Tab 填入 · Esc 收起 · Enter 提交
              {items.length > PAGE_SIZE
                ? ` · ${selected + 1}/${items.length}${aboveCount ? ` ↑${aboveCount}` : ""}${belowCount ? ` ↓${belowCount}` : ""}`
                : ""}
            </Text>
          </Box>
        </Box>
      ) : (
        <Box width="100%" paddingX={1} justifyContent="space-between" flexDirection="row">
          <Text wrap="truncate-end">
            <Text color="#38BDF8">[DevKit v{VERSION}]</Text> <Text color="#34D399">离线只读</Text>
            {modulePath.length > 0 && <Text color="#94A3B8"> /{modulePath.join(" / ")}</Text>}
          </Text>
          {cols >= 68 && <Text color="#64748B">Tab 补全 · Ctrl+L 清屏 · /exit 退出</Text>}
        </Box>
      )}
    </Box>
  );
}

export async function runInkWorkbench(registry: Registry, session: Session): Promise<number> {
  let data: Record<string, unknown>;
  try {
    data = latest(expandUser(loadConfig().storage!.db_path));
  } catch {
    data = { state: "unavailable" };
  }
  const statusText = describe(data);
  const cwd = process.cwd();
  printWelcomeHeader(statusText, cwd);
  const instance = render(
    <WorkbenchApp registry={registry} session={session} initialStatus={statusText} cwd={cwd} />,
    { exitOnCtrlC: false, interactive: true },
  );
  await instance.waitUntilExit();
  return 0;
}
