/**
 * Single-file compiler script for `dist/devctl`.
 * Stubs ink's optional dev-only `react-devtools-core` import so the compiled
 * binary runs offline with zero external package lookups. Also writes a
 * `<binary>.sha256` sidecar so installers and releases can verify the payload.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const outfile = process.platform === "win32" ? "dist/devctl.exe" : "dist/devctl";
const result = await Bun.build({
  // `entry.ts` runs unconditionally; `main.ts` keeps `import.meta.main` for
  // direct `bun run src/main.ts` usage and for imports from tests.
  entrypoints: ["src/entry.ts"],
  minify: true,
  compile: { outfile },
  plugins: [
    {
      name: "stub-react-devtools-core",
      setup(build) {
        build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
          path: "react-devtools-core",
          namespace: "stub",
        }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export default { connectToDevTools() {} };",
          loader: "js",
        }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const digest = createHash("sha256").update(readFileSync(outfile)).digest("hex");
const checksum = `${digest}  ${basename(outfile)}\n`;
writeFileSync(`${outfile}.sha256`, checksum);
console.log(`built ${outfile} (${digest})`);
console.log(`checksum ${outfile}.sha256`);
