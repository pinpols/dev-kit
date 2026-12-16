/**
 * Pure reverse history search over the workbench's allowlisted read-only history.
 *
 * Searches newest-first, case-insensitively, deduplicating identical entries.
 * Search queries are transient UI state and must never be persisted to history.
 */
export function findHistoryMatches(history: readonly string[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (!item || seen.has(item)) continue;
    if (!needle || item.toLowerCase().includes(needle)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}
