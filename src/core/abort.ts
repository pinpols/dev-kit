/**
 * Combined AbortSignal with `timer.unref()` (borrowed from Claude Code's
 * `src/utils/combinedAbortSignal.ts` @ 3da94d5).
 *
 * Under Bun, `AbortSignal.timeout()` retains native timer memory until the
 * timeout fires. Using explicit `setTimeout` + `clearTimeout` + `timer.unref()`
 * frees resources immediately on cleanup and never keeps the event loop alive.
 */
export interface CombinedAbortResult {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  cleanup: () => void;
}

export function createCombinedAbortSignal(
  signal?: AbortSignal,
  opts: { signalB?: AbortSignal; timeoutMs?: number } = {},
): CombinedAbortResult {
  const combined = new AbortController();
  let timedOut = false;

  if (signal?.aborted || opts.signalB?.aborted) {
    combined.abort();
    return { signal: combined.signal, isTimedOut: () => false, cleanup: () => {} };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!combined.signal.aborted) combined.abort();
  };

  if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      timer = undefined;
      if (!combined.signal.aborted) combined.abort();
    }, opts.timeoutMs);
    timer.unref?.();
  }

  signal?.addEventListener("abort", onAbort, { once: true });
  opts.signalB?.addEventListener("abort", onAbort, { once: true });

  const cleanup = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    signal?.removeEventListener("abort", onAbort);
    opts.signalB?.removeEventListener("abort", onAbort);
  };

  return { signal: combined.signal, isTimedOut: () => timedOut, cleanup };
}
