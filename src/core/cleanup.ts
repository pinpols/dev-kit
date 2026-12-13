/**
 * Centralized graceful-shutdown cleanup registry (borrowed from Claude Code's
 * `src/utils/cleanupRegistry.ts` @ 3da94d5).
 *
 * Keeps cleanup registration decoupled from `main.ts` so locks, subprocesses,
 * and temporary resources can register teardown hooks without import cycles.
 */
const cleanups = new Set<() => void | Promise<void>>();

/** Register a sync or async cleanup callback. Returns an unregister function. */
export function registerCleanup(fn: () => void | Promise<void>): () => void {
  cleanups.add(fn);
  return () => {
    cleanups.delete(fn);
  };
}

/** Run all registered cleanups concurrently; errors are isolated per handler. */
export async function runCleanups(): Promise<void> {
  const snapshot = [...cleanups];
  cleanups.clear();
  await Promise.allSettled(snapshot.map((fn) => Promise.resolve().then(fn)));
}

export function cleanupCount(): number {
  return cleanups.size;
}
