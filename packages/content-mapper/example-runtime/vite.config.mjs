import openfga from "@awam/openfga-content-mapper/vite";
export default {
  plugins: [openfga()],
  build: { ssr: "src/usage.ts", outDir: "dist/vite", emptyOutDir: true, minify: false },
};
