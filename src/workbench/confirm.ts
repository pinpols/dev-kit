/**
 * Shared standalone zero-history `yes` confirmation prompt for mutating actions.
 * Enforces W1.6: default-cancel on Enter, EOF, SIGINT, or any non-"yes" input.
 */
import { createInterface } from "node:readline";

export async function askYesConfirmation(operation: string): Promise<boolean> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    historySize: 0,
  });
  try {
    const answer = await new Promise<string>((res) => {
      let done = false;
      rl.on("SIGINT", () => {
        if (!done) {
          done = true;
          process.stderr.write("\n");
          res("");
        }
      });
      rl.on("close", () => {
        if (!done) {
          done = true;
          res("");
        }
      });
      rl.question(
        `\x1b[38;2;251;191;36m▲\x1b[0m ${operation} · 输入 yes 确认 [默认取消] `,
        (ans) => {
          if (!done) {
            done = true;
            res(ans);
          }
        },
      );
    });
    return answer.trim() === "yes";
  } finally {
    rl.close();
  }
}
