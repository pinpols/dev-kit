/**
 * Non-fullscreen inline line editor with live Claude-Code-style candidate dropdown.
 *
 * Pure `node:readline` keypress events + raw mode + ANSI cursor positioning.
 * Zero third-party dependencies, no alternate screen buffer. Loaded on demand
 * only in interactive color TTYs when `DEVKIT_BASIC !== "1"`.
 *
 * Contract (AGENTS.md W1.6):
 *   - Candidates come solely from static `CommandSpec` metadata (`suggestions()`).
 *   - Selecting a candidate fills the input buffer; it NEVER executes directly.
 *   - Only explicitly allowed history entries are recalled via ↑/↓ when menu closed.
 *   - Confirmation prompts run without dropdown or history.
 */
import { emitKeypressEvents, type Key } from "node:readline";
import {
  commandIcon,
  divider,
  fitVisible,
  padVisible,
  palette,
  termWidth,
  visibleWidth,
} from "../ui/theme.ts";

export type EditorEvent = { k: "line"; v: string } | { k: "sigint" } | { k: "eof" };

export interface InlinePromptOptions {
  prompt: string;
  getCandidates?: (line: string) => [number, Map<string, string>];
  history?: string[];
  enableMenu?: boolean;
  statusLine?: string;
}

const MAX_ITEMS = 8;

/**
 * Read one line interactively with a live candidate dropdown rendered below the
 * prompt line. Cleans up the dropdown completely before resolving.
 */
export function readLineInteractive(opts: InlinePromptOptions): Promise<EditorEvent> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    const p = palette();
    const enableMenu = opts.enableMenu !== false && Boolean(opts.getCandidates);

    emitKeypressEvents(stdin);
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();

    let buf = "";
    let cursor = 0; // code-unit index in buf
    let selected = 0;
    let navigated = false; // true after user explicitly pressed ↑/↓ in menu
    let menuDismissed = false;
    let histIdx = -1;
    let savedBuf = "";
    let renderedMenuLines = 0;

    const getMatches = (): { prefixLen: number; items: Array<[string, string]> } => {
      if (!enableMenu || menuDismissed || !opts.getCandidates) return { prefixLen: 0, items: [] };
      // Show dropdown as soon as user starts typing `/` (or inside a command).
      if (!buf.startsWith("/")) return { prefixLen: 0, items: [] };
      const [prefixLen, map] = opts.getCandidates(buf);
      return { prefixLen, items: [...map.entries()] };
    };

    const clearMenuBelow = () => {
      if (renderedMenuLines > 0) {
        // Save cursor, move down 1 line, clear to end of screen, restore cursor.
        stdout.write("\x1b7\r\n\x1b[J\x1b8");
        renderedMenuLines = 0;
      }
    };

    const framed = Boolean(opts.statusLine);
    let topDrawn = false;

    const render = () => {
      const { items } = getMatches();
      if (items.length === 0) {
        selected = 0;
        navigated = false;
      } else if (selected >= items.length) {
        selected = 0;
      }

      const cols = Math.max(20, termWidth());
      if (framed) {
        if (topDrawn) {
          stdout.write(`\x1b[1A\r\x1b[2K${divider(cols, p)}\r\n`);
        } else {
          stdout.write(`${divider(cols, p)}\r\n`);
          topDrawn = true;
        }
      }

      // Redraw prompt + input line
      const promptVis = visibleWidth(opts.prompt);
      const beforeCursor = buf.slice(0, cursor);
      const cursorCol = Math.min(cols, promptVis + visibleWidth(beforeCursor) + 1);

      stdout.write(`\r\x1b[2K${opts.prompt}${p.white(buf)}`);
      stdout.write("\x1b[J");
      renderedMenuLines = 0;

      const below: string[] = [];
      if (framed) below.push(divider(cols, p));

      if (items.length > 0) {
        const totalW = Math.max(20, cols - 2);
        const visibleItems = items.slice(0, MAX_ITEMS);
        const nameW = Math.min(
          Math.floor(totalW * 0.45),
          Math.max(10, ...visibleItems.map(([k]) => visibleWidth(k))) + 2,
        );
        const descW = Math.max(8, totalW - nameW - 7);

        for (let i = 0; i < visibleItems.length; i++) {
          const [name, desc] = visibleItems[i]!;
          const isSel = i === selected;
          const marker = isSel ? p.accent("❯") : " ";
          const icon = commandIcon(name.replace(/^\//, ""), p.color);
          const label = isSel ? p.bold(padVisible(name, nameW)) : p.accent(padVisible(name, nameW));
          const info = p.dim(fitVisible(desc, descW));
          const row = fitVisible(` ${marker} ${icon}${label} ${info}`, cols);
          below.push(isSel ? p.selectBg(row) : row);
        }
        const more = items.length > MAX_ITEMS ? ` · 共 ${items.length} 项` : "";
        below.push(p.dim(fitVisible(`   ↑↓ 选择 · Tab 填入 · Esc 收起 · Enter 提交${more}`, cols)));
      } else if (opts.statusLine) {
        below.push(` ${fitVisible(opts.statusLine, cols - 2)}`);
      }

      if (below.length > 0) {
        stdout.write(`\r\n${below.join("\r\n")}`);
        renderedMenuLines = below.length;
        stdout.write(`\x1b[${renderedMenuLines}A\x1b[${cursorCol}G`);
      } else {
        stdout.write(`\x1b[${cursorCol}G`);
      }
    };

    const applyCandidate = (items: Array<[string, string]>, prefixLen: number) => {
      const picked = items[selected];
      if (!picked) return;
      const [word] = picked;
      const chars = [...buf];
      const base = prefixLen > 0 ? chars.slice(0, chars.length - prefixLen).join("") : buf;
      const addSpace = !word.endsWith("=");
      buf = `${base}${word}${addSpace ? " " : ""}`;
      cursor = buf.length;
      selected = 0;
      navigated = false;
      menuDismissed = false;
    };

    const onResize = () => render();

    const cleanup = (ev: EditorEvent) => {
      clearMenuBelow();
      stdin.off("keypress", onKey);
      stdout.off("resize", onResize);
      if (stdin.isTTY && !wasRaw) stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\r\n");
      resolve(ev);
    };

    const onKey = (str: string | undefined, key: Key) => {
      if (key.ctrl && key.name === "c") {
        clearMenuBelow();
        stdin.off("keypress", onKey);
        stdout.off("resize", onResize);
        if (stdin.isTTY && !wasRaw) stdin.setRawMode(false);
        stdin.pause();
        stdout.write("\r\n");
        resolve({ k: "sigint" });
        return;
      }
      if (key.ctrl && key.name === "d") {
        if (buf.length === 0) {
          cleanup({ k: "eof" });
        }
        return;
      }
      if (key.name === "escape") {
        menuDismissed = true;
        navigated = false;
        render();
        return;
      }

      const { prefixLen, items } = getMatches();

      if (key.name === "tab") {
        if (items.length > 0) {
          applyCandidate(items, prefixLen);
          render();
        }
        return;
      }

      if (key.name === "return" || key.name === "enter") {
        // W1.6 rule: selecting a highlighted candidate fills it, NEVER executes directly.
        if (navigated && items.length > 0) {
          applyCandidate(items, prefixLen);
          render();
          return;
        }
        cleanup({ k: "line", v: buf });
        return;
      }

      if (key.name === "down") {
        if (items.length > 0) {
          selected = (selected + 1) % Math.min(items.length, MAX_ITEMS);
          navigated = true;
          render();
          return;
        }
        const hist = opts.history ?? [];
        if (histIdx > 0) {
          histIdx--;
          buf = hist[histIdx] ?? "";
          cursor = buf.length;
          render();
        } else if (histIdx === 0) {
          histIdx = -1;
          buf = savedBuf;
          cursor = buf.length;
          render();
        }
        return;
      }

      if (key.name === "up") {
        if (items.length > 0) {
          const cap = Math.min(items.length, MAX_ITEMS);
          selected = (selected - 1 + cap) % cap;
          navigated = true;
          render();
          return;
        }
        const hist = opts.history ?? [];
        if (hist.length > 0 && histIdx + 1 < hist.length) {
          if (histIdx === -1) savedBuf = buf;
          histIdx++;
          buf = hist[histIdx] ?? "";
          cursor = buf.length;
          render();
        }
        return;
      }

      if (key.name === "left") {
        if (cursor > 0) {
          const chars = [...buf.slice(0, cursor)];
          chars.pop();
          cursor = chars.join("").length;
          render();
        }
        return;
      }

      if (key.name === "right") {
        if (cursor < buf.length) {
          const nextChar = [...buf.slice(cursor)][0] ?? "";
          cursor += nextChar.length;
          render();
        }
        return;
      }

      if (key.name === "home" || (key.ctrl && key.name === "a")) {
        cursor = 0;
        render();
        return;
      }

      if (key.name === "end" || (key.ctrl && key.name === "e")) {
        cursor = buf.length;
        render();
        return;
      }

      if (key.ctrl && key.name === "u") {
        buf = buf.slice(cursor);
        cursor = 0;
        menuDismissed = false;
        navigated = false;
        render();
        return;
      }

      if (key.name === "backspace") {
        if (cursor > 0) {
          const before = [...buf.slice(0, cursor)];
          before.pop();
          const newBefore = before.join("");
          buf = newBefore + buf.slice(cursor);
          cursor = newBefore.length;
          menuDismissed = false;
          navigated = false;
          selected = 0;
          render();
        }
        return;
      }

      if (key.name === "delete") {
        if (cursor < buf.length) {
          const after = [...buf.slice(cursor)];
          after.shift();
          buf = buf.slice(0, cursor) + after.join("");
          menuDismissed = false;
          navigated = false;
          render();
        }
        return;
      }

      // Printable character or pasted text
      if (str && !key.ctrl && !key.meta) {
        buf = buf.slice(0, cursor) + str + buf.slice(cursor);
        cursor += str.length;
        menuDismissed = false;
        navigated = false;
        selected = 0;
        render();
      }
    };

    stdin.on("keypress", onKey);
    stdout.on("resize", onResize);
    render();
  });
}
