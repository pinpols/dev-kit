/** argparse-compatible parsing over the CommandSpec tree. No abbreviations. */

import type { Args } from "../core/policy.ts";
import { UsageError } from "../core/result.ts";
import { helpText } from "./help.ts";
import type { Node, Registry } from "./registry.ts";
import type { CommandSpec, OptionSpec } from "./spec.ts";

export type Parsed =
  | { kind: "help"; text: string }
  | { kind: "version" }
  | { kind: "args"; spec: CommandSpec; args: Args };

const looksNegativeNumber = (w: string) => /^-\d+$|^-\d*\.\d+$/.test(w);
const isOption = (w: string) => w.length > 1 && w.startsWith("-") && !looksNegativeNumber(w);

function fail(node: Node): never {
  const prog = ["devctl", ...node.path].join(" ");
  throw new UsageError(`命令或参数无效，请查看 ${prog} --help`);
}

/** argparse reports leftover arguments from the top-level parser. */
function failRoot(registry: Registry): never {
  return fail(registry.root);
}

export function parse(registry: Registry, argv: string[]): Parsed {
  let node = registry.root;
  let i = 0;
  while (node.children.size) {
    const w = argv[i];
    if (w === undefined) fail(node);
    if (w === "-h" || w === "--help") return { kind: "help", text: helpText(node) };
    if (w === "--version" && node === registry.root) return { kind: "version" };
    const next = node.children.get(w);
    if (!next) fail(node);
    node = next;
    i++;
  }
  const spec = node.spec;
  if (!spec) fail(node);
  const opts = spec.options ?? [];
  const byFlag = new Map<string, OptionSpec>();
  for (const o of opts) for (const f of o.flags) byFlag.set(f, o);
  const args: Args = { json: false, plain: false };
  for (const o of opts) {
    args[o.dest] =
      o.kind === "flag" ? false : o.default !== undefined ? structuredClone(o.default) : undefined;
  }
  const seen = new Set<OptionSpec>();
  const groups = new Map<string, OptionSpec>();
  const positional: string[] = [];
  let onlyPositional = false;
  let extras = false;
  for (; i < argv.length; i++) {
    const word = argv[i]!;
    if (onlyPositional || !isOption(word)) {
      positional.push(word);
      continue;
    }
    if (word === "--") {
      onlyPositional = true;
      continue;
    }
    if (word === "-h" || word === "--help") return { kind: "help", text: helpText(node) };
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const name = eq >= 0 ? word.slice(0, eq) : word;
    const inline = eq >= 0 ? word.slice(eq + 1) : undefined;
    const opt = byFlag.get(name);
    if (!opt) {
      extras = true;
      continue;
    }
    if (opt.kind === "flag") {
      if (inline !== undefined) fail(node);
      args[opt.dest] = true;
    } else {
      let value = inline;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || isOption(next)) fail(node);
        value = next;
        i++;
      }
      if (opt.choices && !opt.choices.includes(value)) fail(node);
      if (opt.kind === "int") {
        if (!/^[+-]?\d+$/.test(value.trim())) fail(node);
        const n = Number.parseInt(value, 10);
        if (opt.positive && n < 1) fail(node);
        args[opt.dest] = n;
      } else if (opt.kind === "append") {
        args[opt.dest] = [...(args[opt.dest] ?? []), value];
      } else {
        args[opt.dest] = value;
      }
    }
    if (opt.exclusive) {
      const prior = groups.get(opt.exclusive);
      if (prior && prior !== opt) fail(node);
      groups.set(opt.exclusive, opt);
    }
    seen.add(opt);
  }
  for (const o of opts) if (o.required && !seen.has(o)) fail(node);
  const positions = spec.positionals ?? [];
  if (positional.length < positions.length) fail(node);
  if (extras || positional.length > positions.length) failRoot(registry);
  positions.forEach((p, n) => {
    args[p.dest] = positional[n];
  });
  const [command, second, third] = spec.path;
  args.command = command;
  if (command === "skills") {
    args.skillsCommand = second;
    args.reviewCommand = second === "review" ? third : undefined;
    args.isolateCommand = second === "isolate" ? third : undefined;
    args.unifyCommand = second === "unify" ? third : undefined;
  } else {
    args.action = second;
  }
  args.requiresYes = Boolean(spec.requiresYes);
  return { kind: "args", spec, args };
}
