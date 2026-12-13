/**
 * Reusable terminal layout primitives: adaptive tables, stage pipelines, and trees.
 *
 * Pure string renderers (zero stdout/stderr I/O, zero third-party deps).
 * Follows Claude Code's `MarkdownTable.tsx` principle: keep a 4-column safety
 * margin and automatically degrade wide horizontal layouts to crisp vertical
 * layouts on narrow terminals so output never wraps into broken frames.
 */
import { divider, fitVisible, padVisible, palette, termWidth, visibleWidth } from "./theme.ts";

export type StepStatus = "ok" | "running" | "warn" | "error" | "pending" | "skip";

export interface PipelineStep {
  label: string;
  status: StepStatus;
  detail?: string;
}

export interface TreeNode {
  label: string;
  badge?: string;
  detail?: string;
  children?: TreeNode[];
}

export interface LayoutOptions {
  plain?: boolean;
  /** Override terminal width (useful for deterministic tests). */
  width?: number;
  /** Left gutter spaces (default 2, matching DevKit's unified 2-space gutter). */
  indent?: number;
}

const SAFETY_MARGIN = 4;

function stepGlyph(status: StepStatus, p: ReturnType<typeof palette>): string {
  switch (status) {
    case "ok":
      return p.ok("✓");
    case "running":
      return p.accent("●");
    case "warn":
      return p.medium("▲");
    case "error":
      return p.critical("✕");
    case "skip":
      return p.muted("○");
    default:
      return p.muted("·");
  }
}

/**
 * Adaptive table renderer:
 *   - Wide terminal: borderless table with header hairline and CJK-safe alignment.
 *   - Narrow terminal: automatically switches to vertical key-value cards.
 */
export function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  opts: LayoutOptions = {},
): string {
  const p = palette(opts.plain);
  const indent = " ".repeat(opts.indent ?? 2);
  const avail = Math.max(32, (opts.width ?? termWidth()) - SAFETY_MARGIN - indent.length);

  if (rows.length === 0) return `${indent}${p.muted("(无数据)")}`;

  const colWidths = headers.map((h, i) =>
    Math.max(visibleWidth(h), ...rows.map((r) => visibleWidth(r[i] ?? ""))),
  );
  const gap = 2;
  const totalWidth = colWidths.reduce((a, b) => a + b, 0) + gap * Math.max(0, headers.length - 1);

  // Wide mode: clean borderless table with header underline
  if (totalWidth <= avail) {
    const out: string[] = [];
    const headRow = headers
      .map((h, i) => p.dim(padVisible(h, colWidths[i]!)))
      .join(" ".repeat(gap));
    out.push(`${indent}${headRow}`);
    out.push(`${indent}${divider(Math.min(avail, totalWidth), p)}`);
    for (const r of rows) {
      const cells = headers
        .map((_, i) => padVisible(r[i] ?? "", colWidths[i]!))
        .join(" ".repeat(gap));
      out.push(`${indent}${cells}`);
    }
    return out.join("\n");
  }

  // Narrow fallback: vertical key-value cards (Claude Code MarkdownTable pattern)
  const keyW = Math.min(14, Math.max(4, ...headers.map((h) => visibleWidth(h))));
  const valW = Math.max(12, avail - keyW - 3);
  const cards: string[] = [];
  rows.forEach((r, idx) => {
    const lines = headers.map((h, i) => {
      const val = r[i] ?? "";
      return `${indent}${p.dim(padVisible(h, keyW))}  ${fitVisible(val, valW).trimEnd()}`;
    });
    if (idx > 0) cards.push(`${indent}${divider(Math.min(avail, 36), p)}`);
    cards.push(lines.join("\n"));
  });
  return cards.join("\n");
}

/**
 * Multi-stage workflow pipeline renderer:
 *   - Wide terminal: horizontal flow `[✓ 盘点 85] ──▶ [✓ 缓存 146] ──▶ [▲ 双引擎]`
 *   - Narrow terminal: vertical step timeline with `│` connectors.
 */
export function renderPipeline(steps: readonly PipelineStep[], opts: LayoutOptions = {}): string {
  if (steps.length === 0) return "";
  const p = palette(opts.plain);
  const indent = " ".repeat(opts.indent ?? 2);
  const avail = Math.max(32, (opts.width ?? termWidth()) - SAFETY_MARGIN - indent.length);

  const nodes = steps.map((s) => {
    const icon = stepGlyph(s.status, p);
    const label =
      s.status === "pending" || s.status === "skip" ? p.muted(s.label) : p.white(s.label);
    const detail = s.detail ? ` ${p.dim(s.detail)}` : "";
    return `${p.border("[")}${icon} ${label}${detail}${p.border("]")}`;
  });
  const arrow = ` ${p.border("──▶")} `;
  const horizontal = nodes.join(arrow);

  if (visibleWidth(horizontal) <= avail) {
    return `${indent}${horizontal}`;
  }

  // Narrow fallback: vertical timeline
  const labelW = Math.min(18, Math.max(4, ...steps.map((s) => visibleWidth(s.label))));
  const out: string[] = [];
  steps.forEach((s, idx) => {
    const icon = stepGlyph(s.status, p);
    const label =
      s.status === "pending" || s.status === "skip"
        ? p.muted(padVisible(s.label, labelW))
        : p.white(padVisible(s.label, labelW));
    const detail = s.detail ? `  ${p.dim(s.detail)}` : "";
    out.push(`${indent}${icon} ${label}${detail}`);
    if (idx < steps.length - 1) out.push(`${indent}${p.border("│")}`);
  });
  return out.join("\n");
}

/**
 * Hierarchical tree renderer for cross-Agent impact, worktrees, or parent/child tasks.
 */
export function renderTree(root: TreeNode, opts: LayoutOptions = {}): string {
  const p = palette(opts.plain);
  const indent = " ".repeat(opts.indent ?? 2);
  const out: string[] = [];

  const formatNode = (node: TreeNode, isRoot: boolean): string => {
    const title = isRoot ? p.bold(node.label) : p.white(node.label);
    const badge = node.badge ? `  ${node.badge}` : "";
    const detail = node.detail ? `  ${p.dim(node.detail)}` : "";
    return `${title}${badge}${detail}`;
  };

  out.push(`${indent}${formatNode(root, true)}`);

  const visit = (children: readonly TreeNode[], prefix: string) => {
    children.forEach((child, idx) => {
      const last = idx === children.length - 1;
      const branch = p.border(last ? "└── " : "├── ");
      out.push(`${indent}${prefix}${branch}${formatNode(child, false)}`);
      if (child.children?.length) {
        const nextPrefix = prefix + p.border(last ? "    " : "│   ");
        visit(child.children, nextPrefix);
      }
    });
  };

  if (root.children?.length) visit(root.children, "");
  return out.join("\n");
}
