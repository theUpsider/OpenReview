import { copyFile, rm } from "node:fs/promises";
import { build } from "esbuild";

// Keep the SDK and document libraries external: the Gateway supplies the SDK,
// and npm installs the runtime dependencies (including clawpdf's own assets).
await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: ["index.ts"],
  bundle: true,
  format: "esm",
  packages: "external",
  platform: "node",
  target: "node24",
  outfile: "dist/index.js",
});

// The HTTP route uses src/ui/editor.js under api.rootDir, or resolves the
// same file beside the compiled entry when the host supplies no rootDir.
await copyFile("src/ui/editor.js", "dist/editor.js");

// The native page runs in the browser, with no Node or bare SDK imports.
await build({
  entryPoints: ["browser/index.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  outfile: "dist/control-ui/index.js",
});
