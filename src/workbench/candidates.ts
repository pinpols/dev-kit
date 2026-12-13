/**
 * Presentation-only matching for the workbench line editor. Walks static
 * registry metadata (Node/OptionSpec); never runs handlers or validators.
 */
import { NAVIGATION, type Node, type Registry } from "../cli/registry.ts";
import type { OptionSpec } from "../cli/spec.ts";
import { ShlexError, shlexSplit } from "./shlex.ts";

export const NAV_HELP: Record<string, string> = Object.fromEntries(
  NAVIGATION.map((name, i) => [name, ["当前层帮助", "返回根层", "退出会话"][i]!]),
);

const HELP_OPTION: OptionSpec = {
  flags: ["-h", "--help"],
  dest: "help",
  kind: "flag",
  help: "show this help message and exit",
};
const VERSION_OPTION: OptionSpec = { flags: ["--version"], dest: "version", kind: "flag" };

/** Options the parser accepts at `node`, in declaration order (help first). */
function optionsOf(registry: Registry, node: Node): OptionSpec[] {
  const own = node.children.size ? [] : (node.spec?.options ?? []);
  return [HELP_OPTION, ...(node === registry.root ? [VERSION_OPTION] : []), ...own];
}

export function suggestNode(
  registry: Registry,
  words: string[],
  prefix: string,
): Map<string, string> {
  let node: Node = registry.root;
  let pending: OptionSpec | undefined;
  let used = new Set<OptionSpec>();
  let positional = 0;
  const none = new Map<string, string>();
  for (const word of words) {
    if (pending) {
      pending = undefined;
      continue;
    }
    const child = node.children.get(word);
    if (child) {
      node = child;
      positional = 0;
      used = new Set();
      continue;
    }
    const eq = word.indexOf("=");
    const flag = eq >= 0 ? word.slice(0, eq) : word;
    const hasEquals = eq >= 0;
    const opts = optionsOf(registry, node);
    const option = opts.find((o) => o.flags.includes(flag));
    if (!option) {
      if (word.startsWith("-") || node.children.size) return none;
      positional++;
      if (positional > (node.spec?.positionals?.length ?? 0)) return none;
      continue;
    }
    if (hasEquals && option.kind === "flag") return none;
    if (option.kind !== "append") used.add(option);
    if (option.exclusive) {
      for (const o of opts) if (o.exclusive === option.exclusive) used.add(o);
    }
    if (option.kind !== "flag" && !hasEquals) pending = option;
  }

  const choicesOf = (o: OptionSpec) => o.choices ?? [];
  if (pending) {
    return new Map(choicesOf(pending).map((v) => [String(v), pending!.help || pending!.dest]));
  }
  if (prefix.includes("=")) {
    const flag = prefix.slice(0, prefix.indexOf("="));
    const option = optionsOf(registry, node).find((o) => o.flags.includes(flag));
    if (!option || used.has(option)) return none;
    return new Map(choicesOf(option).map((v) => [`${flag}=${v}`, option.help || option.dest]));
  }
  const choices = new Map<string, string>();
  for (const o of optionsOf(registry, node)) {
    if (used.has(o) || o.hidden) continue;
    for (const f of o.flags) choices.set(f, o.help || o.dest.replace(/_/g, " "));
  }
  for (const [name, child] of node.children) choices.set(name, child.summary || name);
  return choices;
}

export function candidates(registry: Registry, words: string[]): string[] {
  return [...suggestNode(registry, words, "").keys()];
}

/** Returns [prefixLength, matches]; matches are full replacement words. */
export function suggestions(
  registry: Registry,
  module: string[],
  rawLine: string,
): [number, Map<string, string>] {
  let line = rawLine.trimStart();
  let empty = false;
  if (!line) {
    line = "/";
    empty = true;
  }
  if (!line.startsWith("/") || line.startsWith("/ ")) return [0, new Map()];
  let words: string[];
  try {
    words = shlexSplit(line.slice(1));
  } catch (e) {
    if (e instanceof ShlexError) return [0, new Map()];
    throw e;
  }
  let prefix = words.length && !/\s/.test(line.at(-1)!) ? words.pop()! : "";
  let choices = suggestNode(registry, [...module, ...words], prefix);
  if (!words.length) {
    prefix = `/${prefix}`;
    const merged = new Map<string, string>();
    for (const [k, v] of [...choices, ...Object.entries(NAV_HELP)]) {
      if (!k.startsWith("-")) merged.set(`/${k}`, v);
    }
    choices = merged;
  }
  let matches = new Map([...choices].filter(([k]) => k.startsWith(prefix)));
  // Fuzzy subsequence fallback for display only (never executes without exact parse).
  if (matches.size === 0 && prefix.length > 1) {
    const needle = prefix.toLowerCase();
    matches = new Map(
      [...choices].filter(([k]) => {
        const hay = k.toLowerCase();
        let qi = 0;
        for (const ch of hay) {
          if (ch === needle[qi]) qi++;
          if (qi === needle.length) return true;
        }
        return false;
      }),
    );
  }
  return [empty ? 0 : [...prefix].length, matches];
}
