import openfga from "@awam/openfga-content-mapper/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [openfga()],
  build: { ssr: "src/usage.ts", outDir: "dist/vite", emptyOutDir: true, minify: false },
});
