## Summary

<!-- Describe what changed and why. -->

## Verification Checklist

- [ ] `bun run typecheck && bun run lint`
- [ ] `bun test` (including `test/boundary.test.ts` and `test/policy.test.ts`)
- [ ] `GOLDEN_ALL=1 bun test test/golden.test.ts` and `bun run golden:check`
- [ ] Updated `docs/commands.md` if CLI commands or options changed
- [ ] Verified no credentials, raw secret previews, or unguarded writes were introduced
- [ ] Mutating commands declare `mutates: true`, `requiresYes: true`, `--yes`, and `describeMutation()`
