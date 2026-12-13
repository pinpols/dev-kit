/**
 * The only place that writes to stdout/stderr (core/ and modules/ never do).
 * Writes wait for the write callback and never call process.exit() afterwards
 * (probe S2: process.exit truncates piped output); EPIPE is swallowed.
 */
let closed = false;

function write(stream: NodeJS.WriteStream, text: string): Promise<void> {
  if (closed || !text) return Promise.resolve();
  return new Promise((resolve) => {
    stream.write(text, (err) => {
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
