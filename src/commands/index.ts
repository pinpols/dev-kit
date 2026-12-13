import { Registry } from "../cli/registry.ts";
import { registerSkills } from "./skills.ts";
import { registerSystem } from "./system.ts";

/** Registration order is the display order of `devctl modules`. */
export const MODULE_NAMES: string[] = ["skills"];

export function buildRegistry(): Registry {
  const reg = new Registry();
  registerSystem(reg, () => MODULE_NAMES);
  registerSkills(reg);
  return reg;
}
