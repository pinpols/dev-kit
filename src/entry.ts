/**
 * Entrypoint for the compiled single-file binary only.
 *
 * Kept separate from `main.ts` so the packaged binary never depends on
 * `import.meta.main`: Bun 1.4.5 on Windows produced a binary that exited 0 and
 * printed nothing, which is indistinguishable from the guard evaluating false.
 * `main.ts` stays importable (tests and the workbench keep their fast path).
 */
import { main } from "./main.ts";

const code = await main(process.argv.slice(2));
const { runCleanups } = await import("./core/cleanup.ts");
await runCleanups();
process.exitCode = code;
