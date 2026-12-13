#!/usr/bin/env bun
/**
 * Bootstrap entrypoint: zero-import fast-path for --version, then dynamic
 * dispatch so direct commands never load the interactive workbench.
 */
import { writeOut } from "./cli/output.ts";
import { VERSION } from "./version.ts";

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 1 && argv[0] === "--version") {
    await writeOut(`${VERSION}\n`);
    return 0;
  }

  const [{ buildRegistry }, { dispatch }] = await Promise.all([
    import("./commands/index.ts"),
    import("./cli/dispatch.ts"),
  ]);
  const registry = buildRegistry();
  if (argv.length === 0) {
    const { interactive } = await import("./core/policy.ts");
    if (!interactive()) {
      const [{ usage }, { writeErr }] = await Promise.all([
        import("./cli/help.ts"),
        import("./cli/output.ts"),
      ]);
      await writeErr(`${usage(registry.root)}\n`);
      return 2;
    }
    const { runWorkbench } = await import("./workbench/session.ts");
    return runWorkbench(registry);
  }
  return dispatch(registry, argv);
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2));
  const { runCleanups } = await import("./core/cleanup.ts");
  await runCleanups();
  process.exitCode = code;
}
