import { build } from "esbuild";
import openfga from "openfga-content-mapper/esbuild";
await build({ entryPoints: ["src/usage.ts"], bundle: true, platform: "node", format: "esm", outfile: "dist/esbuild.mjs", plugins: [openfga()] });
