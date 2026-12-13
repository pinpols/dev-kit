import { Registry } from "../cli/registry.ts";
import { CHECK_NAMES, registerChecks } from "./checks.ts";
import { registerSkills } from "./skills.ts";
import { registerSystem } from "./system.ts";

/** Registration order is the display order of `devctl modules`. */
export const MODULE_NAMES: string[] = ["skills", ...CHECK_NAMES];

export function buildRegistry(): Registry {
  const reg = new Registry();
  registerSystem(reg, () => MODULE_NAMES);
  registerSkills(reg);
  registerChecks(reg);
  return reg;
}
