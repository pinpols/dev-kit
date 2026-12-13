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

/**
 * High-frequency commands surfaced at the top of the `/` palette so the user's
 * most likely action is pre-selected by default instead of low-frequency
 * maintenance commands like `/storage prune` or `/modules`.
 */
const PRIORITY_ORDER: readonly string[] = [
  "/skills scan",
  "/skills unify check",
  "/agent mcp",
  "/agent rules",
  "/security ports",
  "/mac containers",
  "/mac disk",
  "/git overview",
  "/security secrets",
  "/open",
  "/doctor",
  "/java doctor",
  "/git status",
  "/tasks",
];

function priorityRank(cmd: string): number {
  const idx = PRIORITY_ORDER.indexOf(cmd);
  return idx >= 0 ? idx : PRIORITY_ORDER.length;
}

/**
 * Flattened leaf-command suggestions for the interactive workbench palette
 * (Claude-Code style): lets users pick `/skills unify check` or `/git status`
 * in ONE step by typing `/unify`, `/scan`, `/git`, etc., then seamlessly
 * falls back to option/enum completion once a leaf command is complete.
 */
export function workbenchSuggestions(
  registry: Registry,
  module: string[],
  rawLine: string,
  usageScores?: ReadonlyMap<string, number>,
): [number, Map<string, string>] {
  const trimmed = rawLine.trimStart();
  if (!trimmed || trimmed.startsWith("/ ")) return [0, new Map()];

  const hasSlash = trimmed.startsWith("/");
  const body = hasSlash ? trimmed.slice(1) : trimmed;
  const normalizedRaw = hasSlash ? trimmed : `/${trimmed}`;
  const tokens = body.trim().length ? body.trim().split(/\s+/) : [];
  const trailingSpace = /\s$/.test(trimmed);
  const lastToken = !trailingSpace && tokens.length > 0 ? tokens[tokens.length - 1]! : "";

  // Option / option-value completion: ONLY open when the user explicitly types
  // `-...` or is filling a value for an option that takes an argument (e.g. `--engine `).
  if (lastToken.startsWith("-") || body.includes(" -")) {
    const [pLen, raw] = suggestions(registry, module, normalizedRaw);
    if (trailingSpace && [...raw.keys()].every((k) => k.startsWith("-"))) {
      return [0, new Map()];
    }
    const ordered = new Map<string, string>();
    let helpEntry: [string, string] | null = null;
    for (const [k, v] of raw) {
      if (k === "-h" || k === "-v") continue;
      if (k === "--help") {
        helpEntry = [k, "查看此命令帮助"];
        continue;
      }
      ordered.set(k, v);
    }
    if (helpEntry) ordered.set(helpEntry[0], helpEntry[1]);
    return [pLen, ordered];
  }

  // Built-in `cat` subcommand & hat picker completion (`cat ` / `cat hat `)
  if (tokens[0] === "cat" && (tokens.length > 1 || trailingSpace)) {
    // Once a complete `cat <style>` or `cat hat <hat>` is followed by a space, close dropdown.
    if (
      (tokens.length >= 2 && tokens[1] !== "hat" && trailingSpace) ||
      (tokens.length >= 3 && tokens[1] === "hat" && trailingSpace)
    ) {
      return [0, new Map()];
    }
    const subChoices: Array<[string, string]> =
      tokens[1] === "hat" && (tokens.length > 2 || trailingSpace)
        ? [
            ["crown", "小皇冠 \\^^^/"],
            ["tophat", "小礼帽 [___]"],
            ["halo", "天使光环 (   )"],
            ["wizard", "巫师帽 /^\\"],
            ["beanie", "毛线帽 (___)"],
            ["propeller", "竹蜻蜓 -+-"],
            ["none", "摘掉帽子"],
            ["random", "随机抽取帽子"],
          ]
        : [
            ["chibi", 'Q版收爪 (")_(")~'],
            ["drape", "垂肩坐姿 / u   u \\~"],
            ["sit", "完整坐姿（4 行含躯干与翘尾）"],
            ["classic", "经典圆团 ( u   u )~"],
            ["random", "随机抽取皮肤与帽子"],
            ["hat", "切换头顶小帽子"],
            ["status", "查看当前小猫配置"],
            ["on", "显示小猫"],
            ["off", "隐藏小猫"],
          ];
    const part = trailingSpace ? "" : lastToken.toLowerCase();
    const filtered = subChoices.filter(
      ([k, d]) => !part || k.startsWith(part) || d.toLowerCase().includes(part),
    );
    return [[...part].length, new Map(filtered)];
  }

  // Complete leaf command followed by space -> close dropdown so user can press Enter directly!
  if (tokens.length > 0 && trailingSpace) {
    const exact = registry.find([...module, ...tokens]);
    if (exact?.spec) return [0, new Map()];
  }

  // Collect all flat leaf commands under the current scope (`module` or root).
  const startNode = module.length ? registry.find(module) : registry.root;
  if (!startNode) return [0, new Map()];

  const prefixChar = hasSlash ? "/" : "";
  const flat: Array<[string, string]> = [];
  const collect = (node: Node, prefixParts: string[]) => {
    if (node.spec) {
      const cmd = `${prefixChar}${prefixParts.join(" ")}`;
      const badge = node.spec.mutates ? " [需 --yes]" : "";
      flat.push([cmd, `${node.spec.summary}${badge}`]);
      return;
    }
    for (const [name, child] of node.children) {
      collect(child, [...prefixParts, name]);
    }
  };
  collect(startNode, []);
  for (const [nav, desc] of Object.entries(NAV_HELP)) {
    flat.push([`${prefixChar}${nav}`, desc]);
  }
  flat.push([`${prefixChar}tasks`, "查看/取消后台运行中的任务"]);
  flat.push([
    `${prefixChar}open`,
    "用系统默认应用打开最新或指定编号报告（open [编号|html|md|csv|dir]）",
  ]);
  flat.push([`${prefixChar}cd`, "切换工作目录（报告默认保存到新目录）"]);
  flat.push([`${prefixChar}pwd`, "显示当前工作目录"]);
  flat.push([
    `${prefixChar}cat`,
    "切换小猫皮肤（chibi / drape / sit / classic / random / hat / on / off）",
  ]);
  flat.push([
    `${prefixChar}cat hat`,
    "切换小猫帽子（crown / tophat / halo / wizard / beanie / propeller / none）",
  ]);
  flat.push([`${prefixChar}pet`, "摸摸小猫（触发 5 帧飘心彩蛋）"]);

  const canonical = (cmd: string) => (cmd.startsWith("/") ? cmd : `/${cmd}`);
  const scoreOf = (cmd: string) => usageScores?.get(canonical(cmd)) ?? 0;

  const query = body.toLowerCase();
  const replaceLen = [...trimmed].length;
  if (query === "") {
    flat.sort(
      (a, b) =>
        scoreOf(b[0]) - scoreOf(a[0]) ||
        priorityRank(canonical(a[0])) - priorityRank(canonical(b[0])),
    );
    return [replaceLen, new Map(flat)];
  }

  // Rank (aligned with Claude Code commandSuggestions.ts):
  //   0) command prefix match
  //   1) command segment/token match (e.g. `unify` -> `skills unify check`)
  //   2) fuzzy subsequence match (e.g. `skls` -> `skills ...`)
  //   3) description match (e.g. `整理` -> `skills unify check`, `快照` -> `storage backup`)
  const qTokens = query.split(/\s+/).filter(Boolean);
  const scored: Array<{ rank: number; entry: [string, string] }> = [];
  for (const entry of flat) {
    const hayNoSlash = canonical(entry[0]).slice(1).toLowerCase();
    const desc = entry[1].toLowerCase();
    if (hayNoSlash.startsWith(query)) {
      scored.push({ rank: 0, entry });
    } else if (qTokens.every((t) => hayNoSlash.includes(t))) {
      scored.push({ rank: 1, entry });
    } else {
      let qi = 0;
      const needle = query.replace(/\s+/g, "");
      let fuzzy = false;
      for (const ch of hayNoSlash) {
        if (ch === needle[qi]) qi++;
        if (qi === needle.length) {
          fuzzy = true;
          break;
        }
      }
      if (fuzzy) {
        scored.push({ rank: 2, entry });
      } else if (qTokens.every((t) => desc.includes(t))) {
        scored.push({ rank: 3, entry });
      }
    }
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      scoreOf(b.entry[0]) - scoreOf(a.entry[0]) ||
      priorityRank(canonical(a.entry[0])) - priorityRank(canonical(b.entry[0])),
  );
  return [replaceLen, new Map(scored.map((s) => s.entry))];
}
