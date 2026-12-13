/**
 * Shared terminal design system for DevKit (inspired by Claude Code / OpenCode).
 *
 * Pure ANSI SGR + Unicode rounded box-drawing (`╭ ─ ╮ │ ╰ ╯`) + `Bun.stringWidth`
 * for exact CJK alignment. Zero third-party dependencies. Automatically degrades
 * to plain text when `plain` is set, stdout is not a TTY, `NO_COLOR` is set, or
 * `TERM=dumb`.
 */
import { homedir } from "node:os";

export function useColor(plain = false): boolean {
  if (plain) return false;
  if (!process.stdout.isTTY) return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  const term = process.env.TERM ?? "";
  if (term === "dumb" || term === "unknown") return false;
  return true;
}

export function stripAnsi(text: string): string {
  return Bun.stripANSI(text);
}

export function visibleWidth(text: string): number {
  return Bun.stringWidth(stripAnsi(text));
}

export function padVisible(text: string, width: number): string {
  const pad = Math.max(0, width - visibleWidth(text));
  return text + " ".repeat(pad);
}

/** Shorten home directory prefix to `~` for human-readable terminal display. */
export function tildePath(path: string, home = process.env.HOME || homedir()): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

export interface Palette {
  color: boolean;
  brand: (s: string) => string;
  bold: (s: string) => string;
  dim: (s: string) => string;
  ok: (s: string) => string;
  warn: (s: string) => string;
  err: (s: string) => string;
  info: (s: string) => string;
  muted: (s: string) => string;
  accent: (s: string) => string;
}

export function palette(plain = false): Palette {
  const color = useColor(plain);
  const wrap = (code: string) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  return {
    color,
    brand: wrap("1;36"),
    bold: wrap("1"),
    dim: wrap("2"),
    ok: wrap("32"),
    warn: wrap("33"),
    err: wrap("31"),
    info: wrap("36"),
    muted: wrap("90"),
    accent: wrap("36"),
  };
}

/** Render a sleek rounded card (`╭─ title ──╮ ... ╰──╯`) with CJK-safe width. */
export function card(
  title: string,
  bodyLines: string[],
  opts: { plain?: boolean; minWidth?: number } = {},
): string {
  const p = palette(opts.plain);
  const contentWidth = Math.max(
    opts.minWidth ?? 44,
    visibleWidth(title) + 2,
    ...bodyLines.map((l) => visibleWidth(l)),
  );
  const innerWidth = contentWidth + 2;
  const titlePart = title ? ` ${p.brand(title)} ` : "";
  const titleVis = title ? visibleWidth(title) + 2 : 0;
  const rightBar = Math.max(1, innerWidth - 1 - titleVis);
  const top = p.dim("╭─") + titlePart + p.dim(`${"─".repeat(rightBar)}╮`);
  const bottom = p.dim(`╰${"─".repeat(innerWidth)}╯`);
  const rows = bodyLines.map(
    (line) => `${p.dim("│")} ${padVisible(line, contentWidth)} ${p.dim("│")}`,
  );
  return [top, ...rows, bottom].join("\n");
}
