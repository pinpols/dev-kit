/** Static registration. Conflicts are errors, never silently resolved (CLI-03). */
import type { CommandSpec } from "./spec.ts";

export const NAVIGATION = ["help", "back", "exit"] as const;

export interface Node {
  name: string;
  path: string[];
  summary: string;
  children: Map<string, Node>;
  spec?: CommandSpec;
}

export class Registry {
  readonly root: Node = {
    name: "devctl",
    path: [],
    summary: "DevKit 本地开发维护工具",
    children: new Map(),
  };
  readonly sources = new Map<string, string>();

  /** `source` names the registering module so conflicts can name both sides. */
  add(spec: CommandSpec, source: string, groupSummaries: Record<string, string> = {}): void {
    let node = this.root;
    spec.path.forEach((name, i) => {
      const key = spec.path.slice(0, i + 1).join(" ");
      if ((NAVIGATION as readonly string[]).includes(name)) {
        throw new Error(`reserved command: devctl ${key} (${source})`);
      }
      let next = node.children.get(name);
      const leaf = i === spec.path.length - 1;
      if (!next) {
        next = {
          name,
          path: spec.path.slice(0, i + 1),
          summary: groupSummaries[key] ?? "",
          children: new Map(),
        };
        node.children.set(name, next);
        if (leaf) this.sources.set(key, source);
      } else if (leaf || next.spec) {
        throw new Error(
          `command conflict: devctl ${key} registered by ${this.sources.get(key) ?? "?"} and ${source}`,
        );
      }
      if (leaf) {
        next.spec = spec;
        next.summary = spec.summary;
        this.sources.set(key, source);
      } else if (groupSummaries[key]) {
        next.summary = groupSummaries[key];
      }
      node = next;
    });
  }

  find(path: string[]): Node | undefined {
    let node: Node | undefined = this.root;
    for (const p of path) node = node?.children.get(p);
    return node;
  }

  /** `{ name: "op1/op2" }` for the modules listing. */
  moduleSummary(names: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, node] of this.root.children) {
      if (names.includes(name)) out[name] = [...node.children.keys()].join("/");
    }
    return out;
  }
}
