/** Test-only pseudo-terminal driver built on Bun.spawn's `terminal` option. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "..", "..", "src", "main.ts");

export class Pty {
  output = "";
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly home: string;

  constructor(args: string[] = [], env: Record<string, string> = {}, home?: string) {
    this.home = home ?? mkdtempSync(join(tmpdir(), "devkit-pty-"));
    const decoder = new TextDecoder();
    this.proc = Bun.spawn([process.execPath, MAIN, ...args], {
      cwd: this.home,
      env: {
        ...process.env,
        HOME: this.home,
        USERPROFILE: this.home,
        TERM: "xterm",
        CI: "",
        NO_COLOR: "1",
        ...env,
      },
      terminal: {
        cols: 120,
        rows: 40,
        data: (_t, d) => {
          this.output += decoder.decode(d, { stream: true });
        },
      },
    });
  }

  /** Send keys one at a time: readline only completes on keystrokes, not pasted blocks. */
  async type(text: string, delay = 6): Promise<void> {
    for (const ch of text) {
      this.proc.terminal!.write(ch);
      await Bun.sleep(delay);
    }
  }

  async waitFor(re: RegExp | string, since = 0, timeout = 10000): Promise<void> {
    const t0 = Date.now();
    const ok = () =>
      typeof re === "string" ? this.output.includes(re, since) : re.test(this.output.slice(since));
    while (!ok()) {
      if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for ${re}\n${this.output}`);
      await Bun.sleep(25);
    }
  }

  get mark(): number {
    return this.output.length;
  }

  async exit(timeout = 8000): Promise<number> {
    const t = setTimeout(() => this.proc.kill(), timeout);
    const code = await this.proc.exited;
    clearTimeout(t);
    this.proc.terminal?.close();
    return code;
  }

  kill(): void {
    this.proc.kill();
  }
}
