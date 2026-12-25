// esbuild plugin: `import { rel } from "./model.fga"` -> plain JS constants.
import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";
import { transformToJS } from "./index.ts";

export default function openfga(): Plugin {
  return {
    name: "openfga",
    setup(build) {
      build.onLoad({ filter: /\.fga$/ }, async (args) => ({
        contents: transformToJS(await readFile(args.path, "utf8")),
        loader: "js",
      }));
    },
  };
}
