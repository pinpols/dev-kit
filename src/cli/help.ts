import type { Node } from "./registry.ts";
import type { OptionSpec } from "./spec.ts";

const flagText = (o: OptionSpec) => {
  const meta = o.choices ? `{${o.choices.join(",")}}` : o.dest.toUpperCase();
  return o.flags.map((f) => (o.kind === "flag" ? f : `${f} ${meta}`)).join(", ");
};

export function usage(node: Node): string {
  const prog = ["devctl", ...node.path].join(" ");
  if (node.children.size) return `usage: ${prog} [-h] {${[...node.children.keys()].join(",")}} ...`;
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
    for (const [name, child] of node.children) lines.push(`  ${name.padEnd(12)} ${child.summary}`);
  } else {
    lines.push("options:", "  -h, --help   show this help message and exit");
    for (const o of node.spec?.options ?? []) {
      if (o.hidden) continue;
      lines.push(`  ${flagText(o)}${o.help ? `  ${o.help}` : ""}`);
    }
    for (const p of node.spec?.positionals ?? [])
      lines.push(`  ${p.dest}${p.help ? `  ${p.help}` : ""}`);
  }
  return lines.join("\n");
}
