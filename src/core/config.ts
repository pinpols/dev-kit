import { homedir } from "node:os";
import { join } from "node:path";
import agentsToml from "../../config/agents.toml";
import defaultsToml from "../../config/defaults.toml";

export type Config = Record<string, Record<string, any>>;

export const defaults = defaultsToml as Config;
export const agents = agentsToml as Record<string, Record<string, string[]>>;

function kind(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  return typeof v;
}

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
      if (
        kind(value) === "int" &&
        !((value as number) >= 1 && (value as number) <= (key === "jobs" ? 32 : 2147483647))
      ) {
        throw new Error("invalid config range");
      }
      if (typeof value === "string" && !(value.startsWith("/") || value.startsWith("~/"))) {
        throw new Error("expected absolute path");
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
