/**
 * Shared standalone zero-history `yes` confirmation prompt for mutating actions.
 * Enforces W1.6: default-cancel on Enter, EOF, SIGINT, or any non-"yes" input,
 * and prints a structured risk/target/backup/rollback preview card when provided.
 */
import { createInterface } from "node:readline";
import type { MutationDescriptor, RiskLevel } from "../core/policy.ts";
import { tildePath } from "../ui/theme.ts";

const RISK_STYLE: Record<RiskLevel, { badge: string; color: string }> = {
  low: { badge: "低风险变更", color: "\x1b[38;2;56;189;248m" },
  medium: { badge: "中风险变更", color: "\x1b[38;2;251;191;36m" },
  high: { badge: "高风险写入", color: "\x1b[38;2;244;63;94m" },
};

/** Format a structured confirmation preview card (exported for tests). */
export function formatConfirmationPreview(
  operation: string,
  descriptor?: MutationDescriptor,
): string {
  const risk = descriptor?.risk ?? "high";
  const { badge, color } = RISK_STYLE[risk];
  const reset = "\x1b[0m";
  const muted = "\x1b[38;2;100;116;139m";
  const slate = "\x1b[38;2;148;163;184m";
  const white = "\x1b[1;38;2;248;250;252m";

  const lines = [`  ${color}▲ ${badge}${reset} ${muted}·${reset} ${white}${operation}${reset}`];
  if (descriptor?.targets && descriptor.targets.length > 0) {
    lines.push(
      `    ${muted}目标${reset}  ${slate}${descriptor.targets.map((t) => tildePath(t)).join(" · ")}${reset}`,
    );
  }
  if (descriptor?.backup) {
    lines.push(`    ${muted}备份${reset}  ${slate}${tildePath(descriptor.backup)}${reset}`);
  }
  if (descriptor?.rollback) {
    lines.push(`    ${muted}回滚${reset}  ${slate}${descriptor.rollback}${reset}`);
  }
  return lines.join("\n");
}

export async function askYesConfirmation(
  operation: string,
  descriptor?: MutationDescriptor,
): Promise<boolean> {
  process.stdout.write(`\n${formatConfirmationPreview(operation, descriptor)}\n`);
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
      rl.question("  \x1b[38;2;251;191;36m❯\x1b[0m 输入 yes 确认 [默认取消] ", (ans) => {
        if (!done) {
          done = true;
          res(ans);
        }
      });
    });
    return answer.trim() === "yes";
  } finally {
    rl.close();
  }
}
