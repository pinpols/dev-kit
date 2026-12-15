import { homedir } from "node:os";
import { join } from "node:path";
import agentsToml from "../../config/agents.toml";
import defaultsToml from "../../config/defaults.toml";
import { isAbsolutePath } from "./platform.ts";

export type Config = Record<string, Record<string, any>>;

export const defaults = defaultsToml as Config;
export const agents = agentsToml as Record<string, Record<string, string[]>>;

function kind(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  return typeof v;
}

const MASCOT_STYLES = new Set(["random", "chibi", "drape", "sit", "classic"]);
const MASCOT_HATS = new Set([
  "random",
  "none",
  "crown",
  "tophat",
  "halo",
  "wizard",
  "beanie",
  "propeller",
]);

/** Validated defaults; throws Error on any invalid override. */
export function loadConfig(home = homedir()): Config {
  const config: Config = structuredClone(defaults);
  let override: Record<string, any>;
  try {
    const text = require("node:fs").readFileSync(join(home, ".config/devkit/config.toml"), "utf8");
    override = Bun.TOML.parse(text) as Record<string, any>;
  } catch (e: any) {
    if (e?.code === "ENOENT") return config;
    throw e;
  }
  for (const [group, values] of Object.entries(override)) {
    if (
      !(group in config) ||
      typeof values !== "object" ||
      values === null ||
      Array.isArray(values)
    ) {
      throw new Error("invalid config group");
    }
    for (const [key, value] of Object.entries(values)) {
      const def = config[group]![key];
      if (def === undefined || kind(value) !== kind(def)) throw new Error("invalid config field");
      if (kind(value) === "int") {
        const max = key === "jobs" ? 32 : key === "sleep_seconds" ? 600 : 2147483647;
        if (!((value as number) >= 1 && (value as number) <= max)) {
          throw new Error("invalid config range");
        }
      }
      if (typeof value === "string") {
        if (group === "mascot" && key === "style") {
          if (!MASCOT_STYLES.has(value)) throw new Error("invalid mascot style");
        } else if (group === "mascot" && key === "hat") {
          if (!MASCOT_HATS.has(value)) throw new Error("invalid mascot hat");
        } else if (!(isAbsolutePath(value) || value === "~" || value.startsWith("~/"))) {
          throw new Error("expected absolute path");
        }
      }
      if (Array.isArray(value) && !value.every((v) => typeof v === "string"))
        throw new Error("invalid roots");
      if ((key === "auto_open" || key === "network_allowed") && value)
        throw new Error("explicit operation required");
      config[group]![key] = value;
    }
  }
  return config;
}

export function expandUser(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}
