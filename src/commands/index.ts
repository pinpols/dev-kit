import { Registry } from "../cli/registry.ts";
import { registerSystem } from "./system.ts";

/** Registration order is the display order of `devctl modules`. */
export const MODULE_NAMES: string[] = [];

export function buildRegistry(): Registry {
  const reg = new Registry();
  registerSystem(reg, () => MODULE_NAMES);
  return reg;
}
