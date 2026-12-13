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
  const lines = [usage(node), ""];
  if (node.summary) lines.push(node.summary, "");
  if (node.children.size) {
    lines.push("commands:");
    for (const [name, child] of node.children) {
      const badge = child.spec?.mutates ? " [需 --yes]" : "";
      lines.push(`  ${name.padEnd(12)} ${child.summary}${badge}`);
    }
    if (node.path.length === 0) {
      lines.push("", "options:", "  -h, --help    显示帮助信息", "  --version     显示版本号");
    }
  } else {
    const visible = (node.spec?.options ?? []).filter((o) => !o.hidden);
    const rows: Array<[string, string]> = [
      ["-h, --help", "显示帮助信息"],
      ...visible.map((o): [string, string] => [flagText(o), o.help ?? ""]),
    ];
    const width = Math.min(34, Math.max(14, ...rows.map(([k]) => k.length)) + 2);
    lines.push("options:");
    for (const [label, desc] of rows) {
      lines.push(desc ? `  ${label.padEnd(width)} ${desc}` : `  ${label}`);
    }
    for (const p of node.spec?.positionals ?? []) {
      lines.push(p.help ? `  ${p.dest.padEnd(width)} ${p.help}` : `  ${p.dest}`);
    }
  }
  return lines.join("\n");
}
