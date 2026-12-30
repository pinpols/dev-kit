/**
 * Inline Ink authorization card for mutating (`requiresYes`) commands.
 *
 * Strictly presentation-only: renders risk tier, targets, backup, rollback, and
 * an isolated zero-history `yes` input buffer. Default-cancel semantics and
 * input handling live in `ink-workbench.tsx`.
 */
import { Box, Text } from "ink";
import type { MutationDescriptor, RiskLevel } from "../core/policy.ts";
import { tildePath } from "../ui/theme.ts";

const RISK_META: Record<RiskLevel, { label: string; color: string }> = {
  low: { label: "低风险变更", color: "#38BDF8" },
  medium: { label: "中风险变更", color: "#FBBF24" },
  high: { label: "高风险写入", color: "#F43F5E" },
};

export interface PendingConfirmation {
  command: string;
  operation: string;
  descriptor?: MutationDescriptor;
  resolve: (approved: boolean) => void;
}

export function ConfirmCard({
  pending,
  input,
  width,
}: {
  pending: PendingConfirmation;
  input: string;
  width: number;
}) {
  const risk = pending.descriptor?.risk ?? "high";
  const meta = RISK_META[risk];
  const cardWidth = Math.max(30, Math.min(76, width - 3));
  const targets = pending.descriptor?.targets ?? [];
  const details = pending.descriptor?.details ?? [];
  const backup = pending.descriptor?.backup;
  const rollback = pending.descriptor?.rollback;
  const matchedYes = input.trim() === "yes";

  return (
    <Box flexDirection="column" width={width} paddingLeft={2} paddingRight={1}>
      <Box
        flexDirection="column"
        width={cardWidth}
        borderStyle="round"
        borderColor={meta.color}
        paddingX={1}
      >
        <Text wrap="truncate-end">
          <Text color={meta.color} bold>
            ▲ {meta.label}
          </Text>
          <Text color="#64748B"> · </Text>
          <Text color="#F8FAFC" bold>
            {pending.operation}
          </Text>
        </Text>
        {details.length > 0
          ? details.map((line) => (
              <Text key={line} wrap="truncate-end">
                <Text color="#CBD5E1">{tildePath(line)}</Text>
              </Text>
            ))
          : targets.length > 0 && (
              <Text wrap="truncate-end">
                <Text color="#64748B">目标 </Text>
                <Text color="#CBD5E1">{targets.map((t) => tildePath(t)).join(" · ")}</Text>
              </Text>
            )}
        {backup && (
          <Text wrap="truncate-end">
            <Text color="#64748B">备份 </Text>
            <Text color="#94A3B8">{tildePath(backup)}</Text>
          </Text>
        )}
        {rollback && (
          <Text wrap="truncate-end">
            <Text color="#64748B">回滚 </Text>
            <Text color="#94A3B8">{rollback}</Text>
          </Text>
        )}
      </Box>
      <Box marginTop={0} paddingLeft={1}>
        <Text wrap="truncate-end">
          <Text color="#FBBF24" bold>
            ❯{" "}
          </Text>
          <Text color="#94A3B8">输入 yes 确认 [默认取消] </Text>
          <Text color={matchedYes ? "#34D399" : "#F8FAFC"} bold>
            {input}
          </Text>
          <Text inverse> </Text>
        </Text>
      </Box>
      <Box paddingLeft={1}>
        <Text color="#64748B">Esc / 空回车 / Ctrl+C 立即取消 · 不写入历史 · 不跨次记忆授权</Text>
      </Box>
    </Box>
  );
}
