/**
 * Cooperative cancellation shared by CLI dispatch and asset-writing handlers.
 *
 * Rule (design §13.2.2, CLI-12): a handler that may write user assets calls
 * `throwIfAborted(ctx.signal)` at every step boundary and immediately before
 * the first write. Dispatch maps `InterruptedError` to exit code 130, so a
 * handler that has not started writing can always refuse cleanly. Once a
 * synchronous write step has begun it is allowed to finish and reports the
 * real result: never return 130 while a write is still in flight.
 */

export class InterruptedError extends Error {
  constructor(message = "操作已中断") {
    super(message);
    this.name = "InterruptedError";
  }
}

/** True when a signal is present and already aborted. */
export const isAborted = (signal?: AbortSignal): boolean => signal?.aborted === true;

/** Throw `InterruptedError` when the caller asked to stop before this step. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (isAborted(signal)) throw new InterruptedError();
}
