/**
 * The only place that writes to stdout/stderr (core/ and modules/ never do).
 * Writes wait for the write callback and never call process.exit() afterwards
 * (probe S2: process.exit truncates piped output); EPIPE is swallowed.
 * Every write passes through `redactSecrets` as a last-line defense against
 * accidental credential leakage from subprocess output or error messages.
 */
import { redactSecrets } from "../core/redact.ts";

let closed = false;

function write(stream: NodeJS.WriteStream, text: string): Promise<void> {
  if (closed || !text) return Promise.resolve();
  const safe = redactSecrets(text);
  return new Promise((resolve) => {
    stream.write(safe, (err) => {
      if (err && (err as NodeJS.ErrnoException).code === "EPIPE") closed = true;
      resolve();
    });
  });
}

process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") closed = true;
});
process.stderr.on("error", () => {});

export const writeOut = (text: string) => write(process.stdout, text);
export const writeErr = (text: string) => write(process.stderr, text);
