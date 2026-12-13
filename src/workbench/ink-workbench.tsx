/**
 * Claude-Code-grade interactive workbench powered by React + Ink (non-fullscreen).
 *
 * Uses Yoga Flexbox layout for true dynamic terminal resizing (zero manual ANSI
 * cursor arithmetic), `<Static>` for native scrollback preservation, and
 * `suspendTerminal` so commands stream native stdout/stderr and handle SIGINT
 * cleanly. Loaded on demand ONLY in interactive color TTYs when
 * `DEVKIT_BASIC !== "1"`; direct commands never import React or Ink.
 */
import { Box, render, Static, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Registry } from "../cli/registry.ts";
import { expandUser, loadConfig } from "../core/config.ts";
import type { Confirm } from "../core/policy.ts";
import { describe, latest } from "../core/summary.ts";
import { COMMAND_ICONS_META } from "../ui/theme.ts";
import { VERSION } from "../version.ts";
import { suggestions } from "./candidates.ts";
import type { Session } from "./session.ts";

const MAX_ITEMS = 8;

interface StaticEntry {
  id: string;
  kind: "banner";
  cwd: string;
  statusText: string;
}

interface ConfirmState {
  operation: string;
  resolve: (ok: boolean) => void;
}

const TONE_HEX: Record<string, string> = {
  ok: "#34D399",
  info: "#38BDF8",
  warn: "#FBBF24",
  brand: "#38BDF8",
  brandEnd: "#818CF8",
  accent: "#22D3EE",
};

function CommandGlyph({ name }: { name: string }) {
  const clean = name.replace(/^\//, "");
  const def = COMMAND_ICONS_META[clean];
  if (!def) return <Text color="#64748B">· </Text>;
  const [glyph, tone] = def;
  return <Text color={TONE_HEX[tone] ?? "#38BDF8"}>{glyph} </Text>;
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
  // Leave 1 column margin so full-width borders never trigger terminal auto-wrap.
  const cols = Math.max(40, (columns || 80) - 1);

  const [staticItems] = useState<StaticEntry[]>([
    { id: "banner", kind: "banner", cwd, statusText: initialStatus },
  ]);
  const [modulePath, setModulePath] = useState<string[]>([...session.module]);
  const [buf, setBuf] = useState("");
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmInput, setConfirmInput] = useState("");

  const historyRef = useRef<string[]>([]);
  const histIdxRef = useRef(-1);
  const savedBufRef = useRef("");

  const { prefixLen, items } = useMemo(() => {
    if (confirmState || dismissed || !buf.startsWith("/")) {
      return { prefixLen: 0, items: [] as Array<[string, string]> };
    }
    const [pLen, map] = suggestions(registry, modulePath, buf);
    return { prefixLen: pLen, items: [...map.entries()] };
  }, [registry, modulePath, buf, dismissed, confirmState]);

  useEffect(() => {
    if (items.length === 0) {
      setSelected(0);
      setNavigated(false);
    } else if (selected >= items.length) {
      setSelected(0);
    }
  }, [items.length, selected]);

  const applyCandidate = (idx: number) => {
    const picked = items[idx];
    if (!picked) return;
    const [word] = picked;
    const chars = [...buf];
    const base = prefixLen > 0 ? chars.slice(0, chars.length - prefixLen).join("") : buf;
    const addSpace = !word.endsWith("=");
    const next = `${base}${word}${addSpace ? " " : ""}`;
    setBuf(next);
    setCursor(next.length);
    setSelected(0);
    setNavigated(false);
    setDismissed(false);
  };

  const remember = (line: string) => {
    const hist = historyRef.current;
    const at = hist.indexOf(line);
    if (at >= 0) hist.splice(at, 1);
    hist.unshift(line);
  };

  const requestConfirm: Confirm = (operation) =>
    new Promise<boolean>((resolve) => {
      setConfirmInput("");
      setConfirmState({ operation, resolve });
    });

  const submitCommand = async (rawLine: string) => {
    const trimmed = rawLine.trim();
    setBuf("");
    setCursor(0);
    setSelected(0);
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
        process.stdout.write(
          `\x1b[38;2;56;189;248m❯\x1b[0m \x1b[1;38;2;248;250;252m${trimmed}\x1b[0m\n`,
        );
        // Note: inside suspendTerminal we use an inline readline confirmation if needed
        keep = await session.execute(trimmed, remember, {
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

      // Dedicated confirmation mode (unused when suspendTerminal handles it, kept for safety)
      if (confirmState) {
        if (key.escape || (key.ctrl && input === "c")) {
          const { resolve } = confirmState;
          setConfirmState(null);
          resolve(false);
          return;
        }
        if (key.return) {
          const { resolve } = confirmState;
          const ok = confirmInput.trim() === "yes";
          setConfirmState(null);
          resolve(ok);
          return;
        }
        if (key.backspace || key.delete) {
          setConfirmInput((s) => [...s].slice(0, -1).join(""));
          return;
        }
        if (input && !key.ctrl && !key.meta) {
          setConfirmInput((s) => s + input);
        }
        return;
      }

      if (key.ctrl && input === "c") {
        setBuf("");
        setCursor(0);
        setSelected(0);
        setNavigated(false);
        setDismissed(false);
        return;
      }

      if (key.ctrl && input === "d") {
        if (buf.length === 0) exit();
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
        // W1.6 contract: selecting a highlighted candidate fills it, NEVER executes directly.
        if (navigated && items.length > 0) {
          applyCandidate(selected);
          return;
        }
        void submitCommand(buf);
        return;
      }

      if (key.downArrow) {
        if (items.length > 0) {
          const cap = Math.min(items.length, MAX_ITEMS);
          setSelected((s) => (s + 1) % cap);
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
          const cap = Math.min(items.length, MAX_ITEMS);
          setSelected((s) => (s - 1 + cap) % cap);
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
          setSelected(0);
        }
        return;
      }

      if (input && !key.ctrl && !key.meta) {
        setBuf((b) => b.slice(0, cursor) + input + b.slice(cursor));
        setCursor((c) => c + input.length);
        setDismissed(false);
        setNavigated(false);
        setSelected(0);
      }
    },
    { isActive: !busy },
  );

  // Silence unused reference warning while keeping hook available
  void requestConfirm;

  const beforeCursor = buf.slice(0, cursor);
  const atCursor = [...buf.slice(cursor)][0] ?? " ";
  const afterCursor = buf.slice(cursor + (cursor < buf.length ? atCursor.length : 0));

  const visibleItems = items.slice(0, MAX_ITEMS);
  const nameW = Math.min(
    Math.floor(cols * 0.4),
    Math.max(12, ...visibleItems.map(([k]) => Bun.stringWidth(k))) + 2,
  );

  return (
    <>
      <Static items={staticItems}>
        {(entry) => (
          <Box key={entry.id} flexDirection="column" marginTop={1} marginBottom={1}>
            <Box flexDirection="row" gap={2}>
              <Box flexDirection="column">
                <Text color="#38BDF8" bold>
                  {" ▐▙███▟▌ "}
                </Text>
                <Text color="#38BDF8" bold>
                  {" ▐█▀█▀█▌ "}
                </Text>
                <Text color="#818CF8" bold>
                  {" ▝▀▘ ▝▀▘ "}
                </Text>
              </Box>
              <Box flexDirection="column">
                <Box flexDirection="row" gap={1}>
                  <Text color="#F8FAFC" bold>
                    DevKit
                  </Text>
                  <Text color="#94A3B8">v{VERSION}</Text>
                </Box>
                <Text color="#94A3B8">本地工作台 · 默认离线 · 只读优先</Text>
                <Text color="#64748B">{entry.cwd}</Text>
              </Box>
            </Box>
            <Box flexDirection="column" marginTop={1} paddingLeft={1}>
              <Text color="#E2E8F0">{entry.statusText}</Text>
              <Text color="#94A3B8">
                输入 <Text color="#38BDF8">/</Text> 浏览全部命令与实时候选 ·{" "}
                <Text color="#38BDF8">/doctor</Text> 环境体检 · <Text color="#38BDF8">/help</Text>{" "}
                帮助
              </Text>
            </Box>
          </Box>
        )}
      </Static>

      <Box flexDirection="column" width={cols}>
        {/* Framed Claude-Code-style full-width input bar */}
        <Box
          width={cols}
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

        {/* Live candidate dropdown OR bottom status bar */}
        {visibleItems.length > 0 ? (
          <Box flexDirection="column" width={cols} paddingX={1}>
            {visibleItems.map(([name, desc], i) => {
              const isSel = i === selected;
              const paddedName = name + " ".repeat(Math.max(0, nameW - Bun.stringWidth(name)));
              return (
                <Box
                  key={name}
                  width={cols - 2}
                  flexDirection="row"
                  backgroundColor={isSel ? "#1E293B" : undefined}
                >
                  <Text color={isSel ? "#38BDF8" : "#64748B"}>{isSel ? "❯ " : "  "}</Text>
                  <CommandGlyph name={name} />
                  <Text color={isSel ? "#F8FAFC" : "#38BDF8"} bold={isSel}>
                    {paddedName}
                  </Text>
                  <Text color="#94A3B8" wrap="truncate-end">
                    {desc}
                  </Text>
                </Box>
              );
            })}
            <Box paddingLeft={2}>
              <Text color="#64748B">
                ↑↓ 选择 · Tab 填入 · Esc 收起 · Enter 提交
                {items.length > MAX_ITEMS ? ` · 共 ${items.length} 项` : ""}
              </Text>
            </Box>
          </Box>
        ) : (
          <Box width={cols} paddingX={1} justifyContent="space-between" flexDirection="row">
            <Box flexDirection="row" gap={1}>
              <Text color="#38BDF8">[DevKit v{VERSION}]</Text>
              <Text color="#34D399">离线只读</Text>
              {modulePath.length > 0 && <Text color="#94A3B8">/{modulePath.join(" / ")}</Text>}
            </Box>
            {cols >= 68 && <Text color="#64748B">Tab 补全 · /help 帮助 · /exit 退出</Text>}
          </Box>
        )}
      </Box>
    </>
  );
}

export async function runInkWorkbench(registry: Registry, session: Session): Promise<number> {
  let data: Record<string, unknown>;
  try {
    data = latest(expandUser(loadConfig().storage!.db_path));
  } catch {
    data = { state: "unavailable" };
  }
  const instance = render(
    <WorkbenchApp
      registry={registry}
      session={session}
      initialStatus={describe(data)}
      cwd={process.cwd()}
    />,
    { exitOnCtrlC: false, interactive: true },
  );
  await instance.waitUntilExit();
  return 0;
}
