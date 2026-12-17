# Security Policy

## Supported Versions

DevKit is maintained on the `main` branch and latest tagged release (`v*`).

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report them privately via [GitHub Security Advisories](https://github.com/pinpols/devkit/security/advisories/new) with:

- A description of the issue and affected command/file;
- Minimal reproduction steps using synthetic/dummy fixtures (never include real credentials);
- Expected vs. actual behavior and OS / Bun version.

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.

## Security Guarantees & Boundaries

- Offline, read-only by default, zero telemetry, zero third-party runtime dependencies in core/modules/adapters.
- Every mutating command requires explicit `--yes` via `src/core/policy.ts` and validates target/backup paths with `assertSafeWritePath()`.
- Compiled release binaries provide `.sha256` sidecars and GitHub SLSA Build Provenance attestations (`gh attestation verify <binary> -R pinpols/devkit`). Commercial Apple Developer ID / Windows Authenticode signatures are not currently attached.
