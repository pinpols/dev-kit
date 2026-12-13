import { commandIcon, padVisible, palette } from "../ui/theme.ts";
import { VERSION } from "../version.ts";
import type { Node } from "./registry.ts";
import type { OptionSpec } from "./spec.ts";

const flagText = (o: OptionSpec) => {
  const meta = o.choices ? `{${o.choices.join(",")}}` : o.dest.toUpperCase();
  return o.flags.map((f) => (o.kind === "flag" ? f : `${f} ${meta}`)).join(", ");
};

export function usage(node: Node): string {
  const prog = ["devctl", ...node.path].join(" ");
  if (node.children.size) {
    const version = node.path.length === 0 ? " [--version]" : "";
    return `usage: ${prog} [-h]${version} {${[...node.children.keys()].join(",")}} ...`;
  }
  const spec = node.spec;
  const parts = (spec?.options ?? []).map((o) => {
    const text =
      o.kind === "flag"
        ? o.flags[0]!
        : `${o.flags[0]} ${o.choices ? `{${o.choices.join(",")}}` : o.dest.toUpperCase()}`;
    return o.required ? text : `[${text}]`;
  });
  const pos = (spec?.positionals ?? []).map((p) => p.dest);
  return `usage: ${[prog, "[-h]", ...parts, ...pos].join(" ")}`;
}

export function helpText(node: Node): string {
  const p = palette();
  const lines: string[] = [];

  if (node.path.length === 0 && p.color) {
    lines.push(`${p.brand("DevKit")} ${p.dim(`v${VERSION}`)}  ${p.dim("·")}  ${node.summary}`, "");
    lines.push(`${p.dim(usage(node))}`, "");
  } else {
    lines.push(p.dim(usage(node)), "");
    if (node.summary) lines.push(p.bold(node.summary), "");
  }

  if (node.children.size) {
    lines.push(p.dim("commands:"));
    for (const [name, child] of node.children) {
      const icon = commandIcon(name, p.color);
      const badge = child.spec?.mutates ? ` ${p.warn("[需 --yes]")}` : "";
      lines.push(`  ${icon}${p.accent(padVisible(name, 12))} ${child.summary}${badge}`);
    }
    if (node.path.length === 0) {
      lines.push(
        "",
        p.dim("options:"),
        `  ${p.accent(padVisible("-h, --help", 14))} 显示帮助信息`,
        `  ${p.accent(padVisible("--version", 14))} 显示版本号`,
      );
    }
  } else {
    const visible = (node.spec?.options ?? []).filter((o) => !o.hidden);
    const rows: Array<[string, string]> = [
      ["-h, --help", "显示帮助信息"],
      ...visible.map((o): [string, string] => [flagText(o), o.help ?? ""]),
    ];
    const width = Math.min(34, Math.max(14, ...rows.map(([k]) => k.length)) + 2);
    lines.push(p.dim("options:"));
    for (const [label, desc] of rows) {
      lines.push(desc ? `  ${p.accent(padVisible(label, width))} ${desc}` : `  ${p.accent(label)}`);
    }
    for (const pos of node.spec?.positionals ?? []) {
      lines.push(
        pos.help
          ? `  ${p.accent(padVisible(pos.dest, width))} ${pos.help}`
          : `  ${p.accent(pos.dest)}`,
      );
    }
  }
  return lines.join("\n");
}
