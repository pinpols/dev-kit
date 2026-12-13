/**
 * Single-file compiler script for `dist/devctl`.
 * Stubs ink's optional dev-only `react-devtools-core` import so the compiled
 * binary runs offline with zero external package lookups.
 */
const result = await Bun.build({
  entrypoints: ["src/main.ts"],
  minify: true,
  compile: { outfile: "dist/devctl" },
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
