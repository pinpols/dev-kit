/** argparse-compatible parsing over the CommandSpec tree. No abbreviations. */

import type { Args } from "../core/policy.ts";
import { type ParseDiagnostic, UsageError } from "../core/result.ts";
import { helpText } from "./help.ts";
import type { Node, Registry } from "./registry.ts";
import type { CommandSpec, OptionSpec } from "./spec.ts";

export type Parsed =
  | { kind: "help"; text: string }
  | { kind: "version" }
  | { kind: "args"; spec: CommandSpec; args: Args };

const looksNegativeNumber = (w: string) => /^-\d+$|^-\d*\.\d+$/.test(w);
const isOption = (w: string) => w.length > 1 && w.startsWith("-") && !looksNegativeNumber(w);

function fail(node: Node, diagnostic?: ParseDiagnostic): never {
  const prog = ["devctl", ...node.path].join(" ");
  throw new UsageError(`命令或参数无效，请查看 ${prog} --help`, diagnostic);
}

/** argparse reports leftover arguments from the top-level parser. */
function failRoot(registry: Registry, diagnostic?: ParseDiagnostic): never {
  return fail(registry.root, diagnostic);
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
  let firstUnknownOpt: string | undefined;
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
      if (!firstUnknownOpt) firstUnknownOpt = name;
      continue;
    }
    if (opt.kind === "flag") {
      if (inline !== undefined) {
        fail(node, { kind: "invalid_value", option: name, expected: "开关选项不接受参数值" });
      }
      args[opt.dest] = true;
    } else {
      let value = inline;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || isOption(next)) {
          fail(node, { kind: "missing", option: name, expected: "缺少参数值" });
        }
        value = next;
        i++;
      }
      if (opt.choices && !opt.choices.includes(value)) {
        fail(node, {
          kind: "invalid_value",
          option: name,
          expected: `仅支持: ${opt.choices.join(" / ")}`,
          suggestion: `${name} ${opt.choices[0]}`,
        });
      }
      if (opt.kind === "int") {
        if (!/^[+-]?\d+$/.test(value.trim())) {
          fail(node, {
            kind: "invalid_value",
            option: name,
            expected: opt.positive ? "必须是正整数" : "必须是整数",
            suggestion: name === "--jobs" ? "--jobs 4" : `${name} 1`,
          });
        }
        const n = Number.parseInt(value, 10);
        if (opt.min !== undefined && opt.max !== undefined && (n < opt.min || n > opt.max)) {
          fail(node, {
            kind: "invalid_value",
            option: name,
            expected: `必须介于 ${opt.min} 和 ${opt.max} 之间`,
            suggestion: name === "--jobs" ? "--jobs 4" : `${name} ${opt.min}`,
          });
        }
        if (opt.min !== undefined && n < opt.min) {
          fail(node, {
            kind: "invalid_value",
            option: name,
            expected: `不能小于 ${opt.min}`,
            suggestion: `${name} ${opt.min}`,
          });
        }
        if (opt.max !== undefined && n > opt.max) {
          fail(node, {
            kind: "invalid_value",
            option: name,
            expected: `不能大于 ${opt.max}`,
            suggestion: `${name} ${opt.max}`,
          });
        }
        if (opt.positive && n < 1) {
          fail(node, {
            kind: "invalid_value",
            option: name,
            expected: "必须是大于 0 的整数",
            suggestion: name === "--jobs" ? "--jobs 4" : `${name} 1`,
          });
        }
        args[opt.dest] = n;
      } else if (opt.kind === "append") {
        args[opt.dest] = [...(args[opt.dest] ?? []), value];
      } else {
        args[opt.dest] = value;
      }
    }
    if (opt.exclusive) {
      const prior = groups.get(opt.exclusive);
      if (prior && prior !== opt) {
        fail(node, {
          kind: "conflict",
          option: name,
          expected: `与 ${prior.flags[0]} 互斥，不能同时使用`,
        });
      }
      groups.set(opt.exclusive, opt);
    }
    seen.add(opt);
  }
  for (const o of opts) {
    if (o.required && !seen.has(o)) {
      fail(node, { kind: "missing", option: o.flags[0], expected: "缺少必填参数" });
    }
  }
  const positions = spec.positionals ?? [];
  if (positional.length < positions.length) {
    const missingPos = positions[positional.length];
    fail(node, {
      kind: "missing",
      option: missingPos?.dest,
      expected: "缺少必填位置参数",
    });
  }
  if (extras || positional.length > positions.length) {
    failRoot(
      registry,
      firstUnknownOpt
        ? { kind: "unknown", option: firstUnknownOpt, expected: "未识别的参数" }
        : { kind: "unknown", expected: "包含多余参数" },
    );
  }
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
