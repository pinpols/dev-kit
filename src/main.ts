#!/usr/bin/env bun
/** Choose the entry mode once. Explicit commands never open a session. */
import { dispatch } from "./cli/dispatch.ts";
import { usage } from "./cli/help.ts";
import { writeErr } from "./cli/output.ts";
import { buildRegistry } from "./commands/index.ts";
import { interactive } from "./core/policy.ts";

export async function main(argv: string[]): Promise<number> {
  const registry = buildRegistry();
  if (argv.length === 0) {
    if (!interactive()) {
      await writeErr(`${usage(registry.root)}\n`);
      return 2;
    }
    const { runWorkbench } = await import("./workbench/session.ts");
    return runWorkbench(registry);
  }
  return dispatch(registry, argv);
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
